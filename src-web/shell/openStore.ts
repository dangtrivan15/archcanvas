import { createStore, useStore, type StoreApi } from 'zustand';
import type { BoundStore } from '../session/bridge';
import type { FilePicker } from '../platform/filePicker';
import { createFilePicker, isDirectoryPickerSupported } from '../platform/filePicker';
import { localFolderSource, type ProjectSource } from '../platform/projectSource';
import { useUiStore } from '../store/uiStore';
import { currentSession } from './currentSession';

// ---------------------------------------------------------------------------
// The page's side of opening a project: the recent list, the failure an open leaves on the
// page, and the actions that pick a folder and hand it to the session.
// ---------------------------------------------------------------------------

export interface RecentProject {
  name: string;
  path: string;       // fs path (Node) or handle name (Web, informational only); `copy:<id>` for a copy
  lastOpened: string;  // ISO timestamp
  /** A folder, or a view-only copy in the site's storage. Entries saved before copies existed have none: folders. */
  kind?: 'folder' | 'copy';
  copyId?: string;
  /** When the copy was made, in ms since the epoch. */
  copiedAt?: number;
}

const RECENT_PROJECTS_KEY = 'archcanvas:recentProjects';
/** Folders kept in Recent. Copies don't count: a copy's entry is the only way back to it, so it stays until removed. */
const MAX_RECENT_PROJECTS = 5;

// ---------------------------------------------------------------------------
// localStorage helpers (safe for SSR / Node / test environments)
// ---------------------------------------------------------------------------

let _localStorage: Storage | null = null;

/** Allow tests to inject a mock localStorage. The recent list is read on first use, so it comes from the storage set by then. */
export function setLocalStorage(storage: Storage | null): void {
  _localStorage = storage;
}

function getStorage(): Storage | null {
  if (_localStorage) return _localStorage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function loadRecentProjects(): RecentProject[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_PROJECTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as RecentProject[];
  } catch {
    return [];
  }
}

function persistRecentProjects(projects: RecentProject[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    // Quota exceeded or storage unavailable — silently ignore
  }
}

function addToRecent(current: RecentProject[], entry: Omit<RecentProject, 'lastOpened'>): RecentProject[] {
  // Remove existing entry with the same path (dedup), add to the front, keep at most MAX_RECENT_PROJECTS folders.
  // Copies don't count: dropping one would orphan its stored files, so a copy stays until the person removes it.
  let folders = 0;
  const next = [{ ...entry, lastOpened: new Date().toISOString() }, ...current.filter((p) => p.path !== entry.path)]
    .filter((p) => p.kind === 'copy' || ++folders <= MAX_RECENT_PROJECTS);
  persistRecentProjects(next);
  return next;
}

function removeFromRecent(current: RecentProject[], path: string): RecentProject[] {
  const next = current.filter((p) => p.path !== path);
  persistRecentProjects(next);
  return next;
}

// ---------------------------------------------------------------------------
// FilePicker injection (configurable for tests)
// ---------------------------------------------------------------------------

let _filePicker: FilePicker | null = null;

/** Inject a custom FilePicker (primarily for testing) */
export function setFilePicker(picker: FilePicker | null): void {
  _filePicker = picker;
}

function getFilePicker(): FilePicker {
  return _filePicker ?? createFilePicker();
}

let _copyPicker: (() => void) | null = null;

/**
 * Registers what shows the folder input Open… uses on a browser without folder access (the input on
 * screen). Returns the unregister, which leaves a newer registration in place.
 */
export function registerCopyPicker(show: () => void): () => void {
  _copyPicker = show;
  return () => {
    if (_copyPicker === show) _copyPicker = null;
  };
}

// ---------------------------------------------------------------------------
// Store definition
// ---------------------------------------------------------------------------

export interface OpenStoreState {
  recentProjects: RecentProject[];
  /**
   * What the last Open, Open Recent or hand-off failed with. The session's `status` and `error` are
   * for its own project's load and saves; a failure to reach a project is the page's.
   */
  error: string | null;
  /**
   * Whether the failure is the start screen's "Failed to load project" card (a failed Open with no project, a
   * hand-off) rather than a banner that leaves the screen as it was (Open Recent, a blocked tab).
   */
  errorCard: boolean;

  /** Picks a folder and opens it: here when no project is open, in a new tab when one is. */
  open: () => Promise<void>;
  /** What a successful Open does once the folder is chosen: load it, list it in recents, keep its handle. */
  openPickedFolder: (source: ProjectSource) => Promise<void>;
  openRecent: (path: string) => Promise<void>;
  /** Lists a project at the front of Recent. */
  addRecent: (entry: Omit<RecentProject, 'lastOpened'>) => void;
  removeRecent: (path: string) => void;
  /** Shows a failure on the start screen's card. */
  reportLoadFailure: (message: string) => void;
  dismissError: () => void;
}

function buildOpenStore(): StoreApi<OpenStoreState> {
  const store = createStore<OpenStoreState>()((set, get) => ({
    recentProjects: loadRecentProjects(),
    error: null,
    errorCard: false,

    open: async () => {
      const file = currentSession().file;
      // Both failures go: a save that failed is cleared by the next Open, as it always was.
      // The message goes; where the next one shows (`errorCard`) stays until a load starts, as the session's `status` did.
      if (get().error) set({ error: null });
      if (file.getState().error) file.setState({ error: null });
      // Without folder access, Open… copies a folder to view. The input shows in this call, while the click or
      // key press still allows it; the folder arrives in `pickCopy`.
      if (!isDirectoryPickerSupported()) {
        _copyPicker?.();
        return;
      }

      let picked: ProjectSource | null;
      try {
        picked = await getFilePicker().pickDirectory();
        if (!picked) return; // user cancelled
        const fs = picked.fs;

        // One project per tab: with one already loaded, the folder opens in a new tab. The picker
        // shows here, where the click was (a new tab can't show one on load); the folder goes over
        // through IndexedDB, as Open Recent's handles do.
        if (file.getState().fs !== null && typeof window !== 'undefined' && typeof window.open === 'function') {
          if (!('getRootHandle' in fs)) return;
          const handle = (fs as { getRootHandle(): FileSystemDirectoryHandle }).getRootHandle();
          const key = `open:${crypto.randomUUID()}`;
          const { storeHandle } = await import('../platform/handleStore');
          await storeHandle(key, handle);
          const tab = window.open(`${window.location.origin}${window.location.pathname}?open=${encodeURIComponent(key)}`, '_blank');
          if (!tab) {
            const { removeHandle } = await import('../platform/handleStore');
            await removeHandle(key).catch(() => {});
            set({ error: 'The browser blocked the new tab. Allow pop-ups for this site, then use Open… again.' });
          }
          return;
        }
      } catch (err) {
        // After an update the banner explains it (AppUpdatedBanner).
        if (useUiStore.getState().appUpdated) return;
        const error = `Couldn't open the folder: ${err instanceof Error ? err.message : String(err)}`;
        // A tab with a project keeps it, and shows the failure in a banner (FileErrorBanner).
        set({ error, errorCard: get().errorCard || file.getState().fs === null });
        return;
      }

      await get().openPickedFolder(picked);
    },

    openPickedFolder: async (source: ProjectSource) => {
      const file = currentSession().file;
      const fs = source.fs;
      set({ error: null, errorCard: false });
      await file.getState().openProject(source);

      // Update recents only on successful load (not needs_onboarding)
      if (file.getState().status === 'loaded') {
        const projectName = file.getState().project?.root.data.project?.name ?? 'Unknown';
        const path = fs.getPath() ?? fs.getName();
        get().addRecent({ name: projectName, path });

        // Persist directory handle in IndexedDB for web Open Recent
        if ('getRootHandle' in fs) {
          import('../platform/handleStore')
            .then(({ storeHandle }) =>
              storeHandle(path, (fs as { getRootHandle(): FileSystemDirectoryHandle }).getRootHandle()),
            )
            .catch(() => {}); // IndexedDB unavailable — ignore
        }
      }
    },

    openRecent: async (path: string) => {
      const file = currentSession().file;
      const hasProject = file.getState().fs !== null;

      try {
        const { getHandle, requestHandlePermission } = await import('../platform/handleStore');
        const handle = await getHandle(path);
        if (!handle) {
          // Handle expired or deleted — remove from recents
          get().removeRecent(path);
          set({ error: 'Project no longer accessible. Removed from recents.' });
          return;
        }
        // Request permission (requires user gesture from the menu click)
        const perm = await requestHandlePermission(handle);
        if (perm !== 'granted') {
          set({ error: 'Permission denied. Please try again.' });
          return;
        }
        if (hasProject) {
          // Project loaded — open in new tab
          window.open(
            `${window.location.origin}${window.location.pathname}?recent=${encodeURIComponent(path)}`,
            '_blank',
          );
        } else {
          // No project — load in-place
          const { WebFileSystem } = await import('../platform/webFileSystem');
          set({ error: null, errorCard: false });
          await file.getState().openProject(localFolderSource(new WebFileSystem(handle)));
        }
      } catch {
        set({ error: 'Failed to open recent project.' });
      }
    },

    addRecent: (entry) => set({ recentProjects: addToRecent(get().recentProjects, entry) }),

    removeRecent: (path) => set({ recentProjects: removeFromRecent(get().recentProjects, path) }),

    reportLoadFailure: (message) => set({ error: message, errorCard: true }),

    dismissError: () => set({ error: null, errorCard: false }),
  }));
  // One failure line used to serve the page and the project: whatever clears the project's (a load starts or
  // succeeds, a save succeeds, onboarding is cancelled) clears the page's. Subscribed on first use, not at import.
  let cleared = currentSession().file.getState().errorsCleared;
  currentSession().file.subscribe((state) => {
    if (state.errorsCleared === cleared) return;
    cleared = state.errorsCleared;
    store.setState({ error: null, errorCard: false });
  });
  return store;
}

// Built on first use, not at module load: the recent list is read then, so a `setLocalStorage` made
// before it is honoured, and nothing runs at import.
let built: StoreApi<OpenStoreState> | undefined;
const openApi = (): StoreApi<OpenStoreState> => (built ??= buildOpenStore());

function useBoundOpenStore(selector?: (state: OpenStoreState) => unknown) {
  return useStore(openApi(), selector ?? ((state: OpenStoreState) => state));
}

/** The page's store for opening projects. It is the page's, not a session's: one for the whole page. */
export const useOpenStore = Object.assign(useBoundOpenStore, {
  getState: () => openApi().getState(),
  getInitialState: () => openApi().getInitialState(),
  setState: ((...args: Parameters<StoreApi<OpenStoreState>['setState']>) =>
    openApi().setState(...args)) as StoreApi<OpenStoreState>['setState'],
  subscribe: (listener: Parameters<StoreApi<OpenStoreState>['subscribe']>[0]) => openApi().subscribe(listener),
}) as BoundStore<OpenStoreState>;
