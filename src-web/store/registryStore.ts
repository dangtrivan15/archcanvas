import { createStore, type StoreApi } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import { loadBuiltins, loadProjectLocal, createRegistry } from '@/core/registry';
import { loadLockfile, saveLockfile, generateLockfile } from '@/core/registry/lockfile';
import type { LockfileData } from '@/core/registry/lockfile';
import type { Session } from '@/session';
import { sessionStore } from '@/session/bridge';

export type RegistryStatus = 'idle' | 'loading' | 'ready' | 'error';

/** A project's types load, as the website's registry service sees it (`loaded`). */
export interface TypesLoad {
  fs: FileSystem;
  writable: boolean;
  /** The load's number: each signal is a new value. */
  seq: number;
}

export interface RegistryStoreState {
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

  /**
   * The latest signal `initialize(fs)` gave the website's registry service, which starts or stops
   * the registry's network work from it; each signal is a new value (`seq`). A view-only load sets
   * it as it starts, before anything is read. A writable one sets it once its types are in the
   * registry (this load's, or a newer one's) and a missing lockfile is written; a load that fails
   * doesn't. It can name a load a newer open has overtaken: the service drops that signal by
   * comparing `fs` with `projectFs()`.
   */
  loaded: TypesLoad | null;
  /** The project the latest `initialize` was for; undefined while only the built-ins are loaded. */
  projectFs(): FileSystem | undefined;

  setInherited(defs: Map<string, NodeDef>): void;
  /**
   * Loads the built-ins, plus `fs`'s own types when given. `onPublished` runs once the types are in
   * the registry (this load's, or a newer one's), before a missing lockfile is written; the returned
   * promise settles after that, once `loaded` is set.
   */
  initialize(fs?: FileSystem, onPublished?: () => void): Promise<void>;
  reloadProjectLocal(fs: FileSystem): Promise<void>;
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

let builtinsMemo: Map<string, NodeDef> | undefined;
/** The built-in types: the same for every session on the page, loaded once and never modified. */
function builtinTypes(): Map<string, NodeDef> {
  return (builtinsMemo ??= loadBuiltins());
}

/** Built-ins overridden by inherited types, outermost base first so the nearest base wins. */
function withInherited(builtins: Map<string, NodeDef>, inherited: Map<string, NodeDef>): Map<string, NodeDef> {
  return inherited.size === 0 ? builtins : new Map([...builtins, ...inherited]);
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

/** One open project's node types over the shared built-ins. */
export function createTypesStore(session: Session): StoreApi<RegistryStoreState> {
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
  /** A disposed session takes no late result. */
  let disposed = false;
  session.own(() => {
    disposed = true;
  });

  /** Whether load number `load`, of `fs`, may still publish: it is of the open project and nothing newer has published. */
  function mayPublish(load: number, fs: FileSystem | undefined): boolean {
    return !disposed && (registryFs === undefined || fs === registryFs) && load > publishedLoad;
  }

  return createStore<RegistryStoreState>()((set, get) => ({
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
    loaded: null,

    projectFs: () => registryFs,

    setInherited: (defs) => {
      if (defs.size === 0 && get().inherited.size === 0) return;
      set({ inherited: defs });
      if (!lastTiers || !get().registry) return;
      const { authored, remoteInstalled, remoteOfficial, lockfile } = lastTiers;
      const { registry, warnings } = createRegistry(
        withInherited(builtinTypes(), defs), authored, lockfile, remoteOfficial, remoteInstalled,
      );
      set({ registry, overrides: extractOverrideKeys(warnings) });
    },

    initialize: async (fs?: FileSystem, onPublished?: () => void) => {
      const load = ++typeLoads;
      registryFs = fs;
      // A view-only project is a pure read: no writes, no requests, and no poll left over from the
      // start-up call that ran before any project was open. Asked of the session at call time, never cached:
      // it answers for the source an open is for, before that source is the session's.
      const writable = !fs || session.file.getState().mayWrite(fs);
      // The registry service stops the status poll on this, before anything is read.
      if (fs && !writable) set({ loaded: { fs, writable, seq: load } });
      set({ status: 'loading' });
      lastTiers = null;
      try {
        const builtins = builtinTypes();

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
        // started, its result stands; after a reload of this project, this open still sets `loaded`
        // below, which starts the project's follow-up work.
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

        // The registry service starts this project's follow-up work from here (update check, official
        // sync, status fetch and poll), unless another project has been opened since.
        if (fs && writable && !disposed) set({ loaded: { fs, writable, seq: load } });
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
        const builtins = builtinTypes();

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
        if (session.file.getState().mayWrite(fs)) await saveLockfile(fs, lockfile);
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
}

export const useRegistryStore = sessionStore('types');

// Expose for E2E tests
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_registryStore__ = useRegistryStore;
}
