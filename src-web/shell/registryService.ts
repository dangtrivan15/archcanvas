// The website's registry service: the page-wide half of the node-type registry. It keeps the community
// registry's status (fetched at start-up and every 5 minutes), the update versions the user dismissed,
// and the network actions on a project's types. When a project's types load it starts that project's
// follow-up work, or for a view-only project stops the poll.
import { create } from 'zustand';
import type { FileSystem } from '@/platform/fileSystem';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import type { Session } from '@/session';
import type { TypesLoad } from '@/store/registryStore';
import { loadLockfile, saveLockfile } from '@/core/registry/lockfile';
import { downloadAndInstallNodeDef } from '@/core/registry/installer';
import { fetchRegistryStats, type RemoteNodeDefRef } from '@/core/registry/remoteRegistry';
import { checkNodeDefUpdates } from '@/core/registry/updateChecker';
import { syncOfficialNodeDefs as syncOfficialNodeDefsFn } from '@/core/registry/officialSync';
import { projectPath } from '@/core/projectFolder';
import { currentSession, subscribeCurrentSession } from './currentSession';
// The service calls its own actions through its exports, as the registry store called them through
// its state, so a test can replace one with vi.spyOn.
import * as service from './registryService';

const POLL_MS = 5 * 60 * 1000;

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

interface RegistryStatusState {
  remoteStatus: 'online' | 'offline' | 'checking' | 'unknown';
  communityTotalCount: number;
  /** Update versions the user dismissed, by type key. Saved in localStorage, for every project. */
  pinnedVersions: Map<string, string>;
  fetchRemoteRegistryStatus(signal?: AbortSignal): Promise<void>;
  dismissUpdate(key: string, version: string): void;
}

/** The community registry as this page sees it, whichever project is open. */
export const useRegistryStatusStore = create<RegistryStatusState>((set, get) => ({
  remoteStatus: 'unknown',
  communityTotalCount: 0,
  pinnedVersions: loadPinnedVersions(),

  fetchRemoteRegistryStatus: async (signal?: AbortSignal) => {
    set({ remoteStatus: 'checking' });
    try {
      const stats = await fetchRegistryStats(signal);
      set({ remoteStatus: 'online', communityTotalCount: stats.totalNodeDefs });
    } catch {
      set({ remoteStatus: 'offline' });
    }
  },

  dismissUpdate: (key: string, version: string) => {
    const newPinned = new Map(get().pinnedVersions);
    newPinned.set(key, version);
    savePinnedVersions(newPinned);
    set({ pinnedVersions: newPinned });
  },
}));

// ---------------------------------------------------------------------------
// The status poll: one per page
// ---------------------------------------------------------------------------

let pollId: ReturnType<typeof setInterval> | null = null;

function stopPoll(): void {
  if (pollId !== null) {
    clearInterval(pollId);
    pollId = null;
  }
}

/** Fetches the registry status now, and every 5 minutes from now. */
function pollStatus(): void {
  const fetchStatus = () => {
    useRegistryStatusStore.getState().fetchRemoteRegistryStatus().catch(() => {});
  };
  fetchStatus();
  stopPoll();
  pollId = setInterval(fetchStatus, POLL_MS);
}

/**
 * Starts the service, once per page: the status poll runs from now, as it does while no project is
 * open, and each project's types load in the website's current session starts or stops the network
 * work. Returns the function that stops it.
 */
export function startRegistryService(): () => void {
  pollStatus();
  let unwatch = watchTypes(currentSession());
  // A swap moves the watch to the new session and asks the registry nothing: the poll stays as the last
  // load left it, so a view-only copy's poll stays stopped back on the start screen.
  const unfollow = subscribeCurrentSession((next) => {
    unwatch();
    unwatch = watchTypes(next);
  });
  return () => {
    unfollow();
    unwatch();
    stopPoll();
  };
}

/** Follows `session`'s project types loads. Returns the unsubscribe. */
function watchTypes(session: Session): () => void {
  return session.types.subscribe((state, prev) => {
    if (state.loaded && state.loaded !== prev.loaded) onTypesLoad(session, state.loaded);
  });
}

function onTypesLoad(session: Session, { fs, writable }: TypesLoad): void {
  // View-only: no update check, official sync, status fetch or poll, and no poll left over from
  // before the project was open.
  if (!writable) {
    stopPoll();
    return;
  }
  const types = session.types.getState();
  // Another project has been opened since: this one's follow-up work would act on a closed project.
  if (types.projectFs() !== fs) return;

  // Fire-and-forget; errors are silent.
  // Deliberately the published count: a type the load just installed counts, one still downloading doesn't.
  if (types.remoteInstalledCount > 0) service.checkForUpdates(session).catch(() => {});
  service.syncOfficialNodeDefs(session, fs).catch(() => {});
  pollStatus();
}

// ---------------------------------------------------------------------------
// Network actions on one session's project
// ---------------------------------------------------------------------------

/** Refuses a write to a view-only project before anything is tried. The session answers for `fs`. */
function requireWritable(session: Session, fs: FileSystem): void {
  if (!session.canEdit(fs).ok) throw new Error(VIEW_ONLY_TEXT);
}

export async function installRemoteNodeDef(session: Session, fs: FileSystem, summary: RemoteNodeDefRef): Promise<void> {
  requireWritable(session, fs);
  await downloadAndInstallNodeDef(fs, summary);
  await session.types.getState().reloadProjectLocal(fs);
  service.checkForUpdates(session).catch(() => {});
}

export async function uninstallRemoteNodeDef(session: Session, fs: FileSystem, namespace: string, name: string): Promise<void> {
  requireWritable(session, fs);
  const types = session.types;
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

  await types.getState().reloadProjectLocal(fs);

  // Drop any pending update notification for this key
  if (types.getState().availableUpdates.has(key)) {
    const newUpdates = new Map(types.getState().availableUpdates);
    newUpdates.delete(key);
    types.setState({ availableUpdates: newUpdates });
  }
}

export async function checkForUpdates(session: Session, signal?: AbortSignal): Promise<void> {
  const types = session.types;
  // A view-only project makes no requests, whoever asks (the menu included).
  const fs = types.getState().projectFs();
  if (fs && !session.canEdit(fs).ok) return;
  const { remoteInstalledVersions } = types.getState();
  if (remoteInstalledVersions.size === 0) return;
  types.setState({ updatesCheckStatus: 'checking' });
  try {
    const updates = await checkNodeDefUpdates(remoteInstalledVersions, signal);
    types.setState({ availableUpdates: updates, updatesCheckStatus: 'done' });
  } catch {
    // Silent here: a failed check learns nothing, so the updates already known stay.
    // Whoever asked for the check reads 'error' and says so.
    types.setState({ updatesCheckStatus: 'error' });
  }
}

export async function applyUpdate(session: Session, fs: FileSystem, namespace: string, name: string): Promise<void> {
  requireWritable(session, fs);
  const types = session.types;
  const key = `${namespace}/${name}`;
  const latestVersion = types.getState().availableUpdates.get(key);
  if (!latestVersion) return;

  const summary: RemoteNodeDefRef = {
    namespace,
    name,
    latestVer: latestVersion,
  };
  await downloadAndInstallNodeDef(fs, summary);
  await types.getState().reloadProjectLocal(fs);

  // Clear the update state for this entry
  const newUpdates = new Map(types.getState().availableUpdates);
  newUpdates.delete(key);
  const newPinned = new Map(useRegistryStatusStore.getState().pinnedVersions);
  newPinned.delete(key);
  savePinnedVersions(newPinned);
  types.setState({ availableUpdates: newUpdates });
  useRegistryStatusStore.setState({ pinnedVersions: newPinned });
}

export async function syncOfficialNodeDefs(session: Session, fs: FileSystem, signal?: AbortSignal): Promise<void> {
  requireWritable(session, fs);
  const types = session.types;
  const changed = await syncOfficialNodeDefsFn(fs, types.getState().lockfile, signal);
  if (changed) {
    await types.getState().reloadProjectLocal(fs);
  }
}

// Expose for E2E tests
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_registryStatus__ = useRegistryStatusStore;
}
