import { create } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import { isWritable } from '../platform/fileSystem';
import { VIEW_ONLY_TEXT } from '../platform/projectSource';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import { loadBuiltins, loadProjectLocal, createRegistry } from '@/core/registry';
import { loadLockfile, saveLockfile, generateLockfile } from '@/core/registry/lockfile';
import type { LockfileData } from '@/core/registry/lockfile';
import { downloadAndInstallNodeDef } from '@/core/registry/installer';
import type { RemoteNodeDefRef } from '@/core/registry/remoteRegistry';
import { fetchRegistryStats } from '@/core/registry/remoteRegistry';
import { checkNodeDefUpdates } from '@/core/registry/updateChecker';
import { syncOfficialNodeDefs as syncOfficialNodeDefsFn } from '@/core/registry/officialSync';
import { projectPath } from '@/core/projectFolder';

export type RegistryStatus = 'idle' | 'loading' | 'ready' | 'error';

interface RegistryStoreState {
  registry: NodeDefRegistry | null;
  status: RegistryStatus;
  /** Types inherited from the projects this one extends; they rank above built-ins and below every tier of this project. */
  inherited: Map<string, NodeDef>;

  // Metadata for status dashboard and AI awareness
  builtinCount: number;
  builtinKeys: Set<string>;
  projectLocalCount: number;
  projectLocalKeys: Set<string>;
  remoteInstalledCount: number;
  remoteInstalledKeys: Set<string>;
  remoteInstalledVersions: Map<string, string>;
  overrides: string[];
  loadErrors: Array<{ file: string; message: string }>;
  /** Project files whose type lost to a newer built-in of the same key. */
  loadWarnings: Array<{ file: string; message: string }>;
  lockfile: LockfileData | null;

  availableUpdates: Map<string, string>;
  /** 'error': the last update check couldn't reach the registry, so `availableUpdates` is from an earlier check. */
  updatesCheckStatus: 'idle' | 'checking' | 'done' | 'error';
  pinnedVersions: Map<string, string>;
  remoteStatus: 'online' | 'offline' | 'checking' | 'unknown';
  communityTotalCount: number;
  fetchRemoteRegistryStatus(signal?: AbortSignal): Promise<void>;
  disposeRemoteStatus(): void;

  setInherited(defs: Map<string, NodeDef>): void;
  /**
   * Loads the built-ins, plus `fs`'s own types when given. `onPublished` runs once the types are in
   * the registry (this load's, or a newer one's), before a missing lockfile is written and the
   * follow-up work starts; the returned promise settles after those.
   */
  initialize(fs?: FileSystem, onPublished?: () => void): Promise<void>;
  reloadProjectLocal(fs: FileSystem): Promise<void>;
  installRemoteNodeDef(fs: FileSystem, summary: RemoteNodeDefRef): Promise<void>;
  uninstallRemoteNodeDef(fs: FileSystem, namespace: string, name: string): Promise<void>;
  checkForUpdates(signal?: AbortSignal): Promise<void>;
  applyUpdate(fs: FileSystem, namespace: string, name: string): Promise<void>;
  dismissUpdate(key: string, version: string): void;
  syncOfficialNodeDefs(fs: FileSystem, signal?: AbortSignal): Promise<void>;
  resolve(type: string): NodeDef | undefined;
  list(): NodeDef[];
  search(query: string): NodeDef[];
  listByNamespace(namespace: string): NodeDef[];
}

/** The project's own tiers as last loaded, kept so inherited types can be swapped without reloading from disk. */
interface Tiers {
  authored: Map<string, NodeDef>;
  remoteInstalled: Map<string, NodeDef>;
  remoteOfficial: Map<string, NodeDef>;
  lockfile: LockfileData | null;
}
let lastTiers: Tiers | null = null;

/**
 * Counts type loads: every `initialize` and `reloadProjectLocal` call takes the next number. A load
 * publishes unless a newer one already has, so an older read never replaces a newer result, of the
 * same project (a slow open under a reload) or not. A newer load that fails publishes nothing, and
 * so never costs an older one its result.
 */
let typeLoads = 0;
/** The number of the load whose types the registry holds. */
let publishedLoad = 0;
/** The project the latest `initialize` was for. The registry holds its types, and reloads only of it. */
let registryFs: FileSystem | undefined;

/** Whether load number `load`, of `fs`, may still publish: it is of the open project and nothing newer has published. */
function mayPublish(load: number, fs: FileSystem | undefined): boolean {
  return (registryFs === undefined || fs === registryFs) && load > publishedLoad;
}

/** Built-ins overridden by inherited types, outermost base first so the nearest base wins. */
function withInherited(builtins: Map<string, NodeDef>, inherited: Map<string, NodeDef>): Map<string, NodeDef> {
  return inherited.size === 0 ? builtins : new Map([...builtins, ...inherited]);
}

let remoteStatusIntervalId: ReturnType<typeof setInterval> | null = null;

const PINNED_VERSIONS_KEY = 'archcanvas:registry-pinned-versions';

function loadPinnedVersions(): Map<string, string> {
  try {
    const raw = localStorage.getItem(PINNED_VERSIONS_KEY);
    if (!raw) return new Map();
    const obj = JSON.parse(raw) as Record<string, string>;
    return new Map(Object.entries(obj));
  } catch { return new Map(); }
}

function savePinnedVersions(map: Map<string, string>): void {
  try {
    localStorage.setItem(PINNED_VERSIONS_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch { /* ignore */ }
}

/** Computes the number of updates that are not dismissed (pinned). */
export function computeEffectiveUpdateCount(
  availableUpdates: Map<string, string>,
  pinnedVersions: Map<string, string>,
): number {
  return [...availableUpdates.entries()]
    .filter(([k, v]) => pinnedVersions.get(k) !== v).length;
}

/** Extract override keys from registry warning messages. */
function extractOverrideKeys(warnings: string[]): string[] {
  return warnings
    .map(w => {
      const match = w.match(/^NodeDef '(.+)' overridden/);
      return match ? match[1] : null;
    })
    .filter((k): k is string => k !== null);
}

/** Refuses a write to a view-only project before anything is tried. */
function requireWritable(fs: FileSystem): void {
  if (!isWritable(fs)) throw new Error(VIEW_ONLY_TEXT);
}

export const useRegistryStore = create<RegistryStoreState>((set, get) => ({
  registry: null,
  status: 'idle',
  inherited: new Map(),
  builtinCount: 0,
  builtinKeys: new Set(),
  projectLocalCount: 0,
  projectLocalKeys: new Set(),
  remoteInstalledCount: 0,
  remoteInstalledKeys: new Set(),
  remoteInstalledVersions: new Map(),
  overrides: [],
  loadErrors: [],
  loadWarnings: [],
  lockfile: null,
  availableUpdates: new Map(),
  updatesCheckStatus: 'idle',
  pinnedVersions: loadPinnedVersions(),
  remoteStatus: 'unknown',
  communityTotalCount: 0,

  fetchRemoteRegistryStatus: async (signal?: AbortSignal) => {
    set({ remoteStatus: 'checking' });
    try {
      const stats = await fetchRegistryStats(signal);
      set({ remoteStatus: 'online', communityTotalCount: stats.totalNodeDefs });
    } catch {
      set({ remoteStatus: 'offline' });
    }
  },

  disposeRemoteStatus: () => {
    if (remoteStatusIntervalId !== null) {
      clearInterval(remoteStatusIntervalId);
      remoteStatusIntervalId = null;
    }
  },

  setInherited: (defs) => {
    if (defs.size === 0 && get().inherited.size === 0) return;
    set({ inherited: defs });
    if (!lastTiers || !get().registry) return;
    const { authored, remoteInstalled, remoteOfficial, lockfile } = lastTiers;
    const { registry, warnings } = createRegistry(
      withInherited(loadBuiltins(), defs), authored, lockfile, remoteOfficial, remoteInstalled,
    );
    set({ registry, overrides: extractOverrideKeys(warnings) });
  },

  initialize: async (fs?: FileSystem, onPublished?: () => void) => {
    const load = ++typeLoads;
    registryFs = fs;
    // A view-only project is a pure read: no writes, no requests, and no poll left over from the
    // start-up call that ran before any project was open. Read at call time, never cached.
    const writable = !fs || isWritable(fs);
    if (!writable) get().disposeRemoteStatus();
    set({ status: 'loading' });
    lastTiers = null;
    try {
      const builtins = loadBuiltins();

      let authored = new Map<string, NodeDef>();
      let remoteInstalled = new Map<string, NodeDef>();
      let remoteOfficialNodeDefs = new Map<string, NodeDef>();
      let loadErrors: Array<{ file: string; message: string }> = [];
      let loadWarnings: Array<{ file: string; message: string }> = [];

      let lockfile: LockfileData | null = null;
      if (fs) {
        // Load lockfile FIRST — needed for file classification
        lockfile = await loadLockfile(fs);
        // Classify files using the lockfile's source field
        const result = await loadProjectLocal(fs, lockfile);
        authored = result.nodeDefs;
        remoteInstalled = result.remoteInstalledNodeDefs;
        remoteOfficialNodeDefs = result.remoteOfficialNodeDefs;
        loadErrors = result.errors;
        loadWarnings = result.warnings;
      }

      // When a newer load (another open, or a reload of this project) has published since this one
      // started, its result stands; after a reload of this project, this open still starts the
      // project's follow-up work below.
      let lockfileToWrite: LockfileData | null = null;
      if (mayPublish(load, fs)) {
        const own = createRegistry(builtins, authored, lockfile, remoteOfficialNodeDefs, remoteInstalled);

        // A lockfile is generated when none existed (from this project's own types only). It is
        // written after the types are published: opening waits for them, not for the write.
        if (!lockfile && fs) {
          lockfile = generateLockfile(own.registry, new Set(authored.keys()), new Set(remoteInstalled.keys()), remoteOfficialNodeDefs);
          // A view-only project keeps the generated lockfile in memory only.
          if (writable) lockfileToWrite = lockfile;
        }

        const inherited = get().inherited;
        const { registry, warnings } = inherited.size === 0
          ? own
          : createRegistry(withInherited(builtins, inherited), authored, lockfile, remoteOfficialNodeDefs, remoteInstalled);
        lastTiers = { authored, remoteInstalled, remoteOfficial: remoteOfficialNodeDefs, lockfile };

        const overrides = extractOverrideKeys(warnings);

        set({
          registry,
          status: 'ready',
          builtinCount: builtins.size,
          builtinKeys: new Set(builtins.keys()),
          projectLocalCount: authored.size,
          projectLocalKeys: new Set(authored.keys()),
          remoteInstalledCount: remoteInstalled.size,
          remoteInstalledKeys: new Set(remoteInstalled.keys()),
          remoteInstalledVersions: lockfile
            ? new Map(
                Object.entries(lockfile.entries)
                  .filter(([, e]) => e.source === 'remote')
                  .map(([k, e]) => [k, e.version]),
              )
            : new Map(),
          overrides,
          loadErrors,
          loadWarnings,
          lockfile,
        });
        publishedLoad = load;

        if (loadErrors.length > 0) {
          console.warn('[registryStore] NodeDef load errors:', loadErrors);
        }
        if (loadWarnings.length > 0 || warnings.length > 0) {
          console.warn('[registryStore] Registry warnings:', [...loadWarnings.map((w) => w.message), ...warnings]);
        }
      }
      onPublished?.();

      if (lockfileToWrite) {
        try {
          await saveLockfile(fs!, lockfileToWrite);
        } catch (err) {
          // The types are loaded either way; the next reload writes the lockfile again.
          console.warn('[registryStore] Could not write the registry lockfile:', err);
        }
      }

      // Another project has been opened since: this one's follow-up work would act on a closed project.
      if (registryFs !== fs) return;

      // View-only: no update check, official sync, status fetch or poll.
      if (!writable) return;

      if (remoteInstalled.size > 0) {
        // Fire-and-forget; errors are silent per spec
        get().checkForUpdates().catch(() => {});
      }

      if (fs) {
        get().syncOfficialNodeDefs(fs).catch(() => {});
      }

      // Fetch remote registry status and start polling
      get().fetchRemoteRegistryStatus().catch(() => {});
      if (remoteStatusIntervalId !== null) {
        clearInterval(remoteStatusIntervalId);
      }
      remoteStatusIntervalId = setInterval(() => {
        get().fetchRemoteRegistryStatus().catch(() => {});
      }, 5 * 60 * 1000);
    } catch (err) {
      if (!mayPublish(load, fs)) return;
      set({ status: 'error' });
      throw err;
    }
  },

  reloadProjectLocal: async (fs: FileSystem) => {
    // The registry holds the types of the project opened last; a reload of another one is stale.
    if (registryFs !== undefined && fs !== registryFs) return;
    const load = ++typeLoads;
    try {
      const builtins = loadBuiltins();

      // Step 1: Load existing lockfile BEFORE loadProjectLocal (for classification)
      const existingLockfile = await loadLockfile(fs);

      // Step 2: Classify files using existing lockfile
      const { nodeDefs: authored, remoteInstalledNodeDefs: remoteInstalled, remoteOfficialNodeDefs, errors: loadErrors, warnings: loadWarnings } =
        await loadProjectLocal(fs, existingLockfile);

      // Step 3: Generate fresh lockfile — pass remoteInstalled and remoteOfficialNodeDefs to temp registry
      //         so generateLockfile sees ALL defs via registry.list()
      const { registry: tempRegistry } = createRegistry(
        builtins, authored, undefined, remoteOfficialNodeDefs, remoteInstalled,
      );
      const lockfile = generateLockfile(
        tempRegistry,
        new Set(authored.keys()),
        new Set(remoteInstalled.keys()),  // preserves source:'remote' entries
        remoteOfficialNodeDefs,  // preserves source:'remote-official' entries
      );
      // A newer load (another reload, or another project's open) has published: its result stands.
      if (!mayPublish(load, fs)) return;
      // A view-only project's lockfile stays the one in memory.
      if (isWritable(fs)) await saveLockfile(fs, lockfile);
      if (!mayPublish(load, fs)) return;

      // Step 4: Final registry with lockfile for resolveVersioned()
      const { registry, warnings } = createRegistry(
        withInherited(builtins, get().inherited), authored, lockfile, remoteOfficialNodeDefs, remoteInstalled,
      );
      lastTiers = { authored, remoteInstalled, remoteOfficial: remoteOfficialNodeDefs, lockfile };

      const overrides = extractOverrideKeys(warnings);

      set({
        registry,
        status: 'ready',
        builtinCount: builtins.size,
        builtinKeys: new Set(builtins.keys()),
        projectLocalCount: authored.size,
        projectLocalKeys: new Set(authored.keys()),
        remoteInstalledCount: remoteInstalled.size,
        remoteInstalledKeys: new Set(remoteInstalled.keys()),
        remoteInstalledVersions: lockfile
          ? new Map(
              Object.entries(lockfile.entries)
                .filter(([, e]) => e.source === 'remote')
                .map(([k, e]) => [k, e.version]),
            )
          : new Map(),
        overrides,
        loadErrors,
        loadWarnings,
        lockfile,
      });
      publishedLoad = load;

      if (loadWarnings.length > 0 || warnings.length > 0) {
        console.warn('[registryStore] Registry warnings:', [...loadWarnings.map((w) => w.message), ...warnings]);
      }
    } catch (err) {
      if (!mayPublish(load, fs)) return;
      // Surface the error in loadErrors so the UI can display it.
      // Keep the previous registry working for continuity.
      const errorMessage = err instanceof Error ? err.message : String(err);
      set({
        loadErrors: [{ file: '(reload)', message: errorMessage }],
      });
      console.error('[registryStore] Reload failed:', err);
    }
  },

  installRemoteNodeDef: async (fs: FileSystem, summary: RemoteNodeDefRef) => {
    requireWritable(fs);
    await downloadAndInstallNodeDef(fs, summary);
    await get().reloadProjectLocal(fs);
    get().checkForUpdates().catch(() => {});
  },

  uninstallRemoteNodeDef: async (fs: FileSystem, namespace: string, name: string) => {
    requireWritable(fs);
    const filename = `${namespace}-${name}.yaml`;
    // Path is relative to the FileSystem root (resolved by the platform layer).
    const filePath = projectPath(`nodedefs/${filename}`);
    try {
      await fs.deleteFile(filePath);
    } catch {
      // File may already be gone (external removal) — proceed with lockfile cleanup.
    }

    const key = `${namespace}/${name}`;
    const existingLockfile = await loadLockfile(fs);
    if (existingLockfile && key in existingLockfile.entries) {
      const { [key]: _removed, ...rest } = existingLockfile.entries;
      void _removed;
      await saveLockfile(fs, {
        ...existingLockfile,
        resolvedAt: new Date().toISOString(),
        entries: rest,
      });
    }

    await get().reloadProjectLocal(fs);

    // Drop any pending update notification for this key
    if (get().availableUpdates.has(key)) {
      const newUpdates = new Map(get().availableUpdates);
      newUpdates.delete(key);
      set({ availableUpdates: newUpdates });
    }
  },

  checkForUpdates: async (signal?: AbortSignal) => {
    // A view-only project makes no requests, whoever asks (the menu included).
    if (registryFs && !isWritable(registryFs)) return;
    const { remoteInstalledVersions } = get();
    if (remoteInstalledVersions.size === 0) return;
    set({ updatesCheckStatus: 'checking' });
    try {
      const updates = await checkNodeDefUpdates(remoteInstalledVersions, signal);
      set({ availableUpdates: updates, updatesCheckStatus: 'done' });
    } catch {
      // Silent here: a failed check learns nothing, so the updates already known stay.
      // Whoever asked for the check reads 'error' and says so.
      set({ updatesCheckStatus: 'error' });
    }
  },

  applyUpdate: async (fs: FileSystem, namespace: string, name: string) => {
    requireWritable(fs);
    const key = `${namespace}/${name}`;
    const latestVersion = get().availableUpdates.get(key);
    if (!latestVersion) return;

    const summary: RemoteNodeDefRef = {
      namespace,
      name,
      latestVer: latestVersion,
    };
    await downloadAndInstallNodeDef(fs, summary);
    await get().reloadProjectLocal(fs);

    // Clear the update state for this entry
    const newUpdates = new Map(get().availableUpdates);
    newUpdates.delete(key);
    const newPinned = new Map(get().pinnedVersions);
    newPinned.delete(key);
    savePinnedVersions(newPinned);
    set({ availableUpdates: newUpdates, pinnedVersions: newPinned });
  },

  syncOfficialNodeDefs: async (fs: FileSystem, signal?: AbortSignal) => {
    requireWritable(fs);
    const changed = await syncOfficialNodeDefsFn(fs, get().lockfile, signal);
    if (changed) {
      await get().reloadProjectLocal(fs);
    }
  },

  dismissUpdate: (key: string, version: string) => {
    const newPinned = new Map(get().pinnedVersions);
    newPinned.set(key, version);
    savePinnedVersions(newPinned);
    set({ pinnedVersions: newPinned });
  },

  resolve: (type: string): NodeDef | undefined => {
    return get().registry?.resolve(type);
  },

  list: (): NodeDef[] => {
    return get().registry?.list() ?? [];
  },

  search: (query: string): NodeDef[] => {
    return get().registry?.search(query) ?? [];
  },

  listByNamespace: (namespace: string): NodeDef[] => {
    return get().registry?.listByNamespace(namespace) ?? [];
  },
}));

// Expose for E2E tests
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_registryStore__ = useRegistryStore;
}
