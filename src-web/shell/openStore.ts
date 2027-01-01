import { createStore, useStore, type StoreApi } from 'zustand';
import type { Session } from '../session';
import type { FilePicker } from '../platform/filePicker';
import { createFilePicker, isDirectoryPickerSupported } from '../platform/filePicker';
import { localFolderSource, NOT_A_PROJECT_TEXT, type ProjectSource } from '../platform/projectSource';
import { useUiStore } from '../store/uiStore';
import type { FileStoreState } from '../store/fileStore';
import { isMissingOrEmpty } from '../storage/folderFiles';
import { serializeCanvas } from '../storage/yamlCodec';
import { PROJECT_FOLDER, MAIN_PATH, isProjectManifest, PROJECT_API_VERSION } from '../core/projectFolder';
import type { ArchTemplate } from '../core/templates/schema';
import type { CopyMeta, Selection, SnapshotStore } from './snapshot';
import { currentSession, replaceSession, subscribeCurrentSession } from './currentSession';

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

/** Opening a copy whose files the browser has cleared. */
export const COPY_GONE_TEXT = 'This copy is gone — pick the folder again';
/** Copying a project with the site's storage full. */
export const COPY_NO_SPACE_TEXT =
  "There isn't enough storage for this copy. Remove a copy from Recent, then pick the folder again.";
/** Copying a project in a browser that gives the site no private storage, as in a private window. */
export const COPY_PRIVATE_WINDOW_TEXT =
  "This browser can't keep a copy in a private window. Open ArchCanvas in a normal window and pick the folder again.";

const copyPath = (copyId: string) => `copy:${copyId}`;

function copyEntry(meta: CopyMeta): Omit<RecentProject, 'lastOpened'> {
  return { name: meta.name, path: copyPath(meta.id), kind: 'copy', copyId: meta.id, copiedAt: meta.copiedAt };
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
// View-only copies (browsers without folder access)
// ---------------------------------------------------------------------------

let _snapshotStore: SnapshotStore | null = null;

/** Inject the copies' store (primarily for testing). With null, the browser's store is made on next use. */
export function setSnapshotStore(store: SnapshotStore | null): void {
  _snapshotStore = store;
}

/**
 * One store for the page: it asks the browser to keep the site's storage on its first copy only, so a
 * declined prompt doesn't come back with every copy. Loaded on demand, like the folder reader.
 */
async function snapshotStore(): Promise<SnapshotStore> {
  if (!_snapshotStore) {
    const { browserSnapshotStore } = await import('./snapshot');
    _snapshotStore ??= browserSnapshotStore();
  }
  return _snapshotStore;
}

type PickedCopy = Extract<Selection, { ok: true }>;

/** The pick waiting on "Replace the copy of …?". */
let _pendingPick: PickedCopy | null = null;

function copyFailure(err: unknown): string {
  const name = (err as { name?: unknown } | null)?.name;
  if (name === 'QuotaExceededError') return COPY_NO_SPACE_TEXT;
  // By name: the class is in the copies' module, which loads on demand (snapshotStore.ts).
  if (name === 'StorageUnavailableError') return COPY_PRIVATE_WINDOW_TEXT;
  return `Couldn't copy the project: ${err instanceof Error ? err.message : String(err)}`;
}

// ---------------------------------------------------------------------------
// Store definition
// ---------------------------------------------------------------------------

export interface OpenStoreState {
  recentProjects: RecentProject[];
  /** Browser prompts precede the project's loading state. Open and Recent share one slot. */
  pendingAccess: 'picker' | 'permission' | null;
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
  /** Opens a folder Recent already lists, once its handle is granted: Recent is left as it is. */
  reopenFolder: (source: ProjectSource) => Promise<void>;
  /** Lists a project at the front of Recent. */
  addRecent: (entry: Omit<RecentProject, 'lastOpened'>) => void;
  removeRecent: (path: string) => void;
  /** Shows a failure on the start screen's card. */
  reportLoadFailure: (message: string) => void;
  dismissError: () => void;

  /**
   * What a browser without folder access does with a picked folder: copies its project into the site's
   * storage and opens the copy view only. The same project name asks first (`pendingReplace`).
   */
  pickCopy: (files: File[]) => Promise<void>;
  /** Opens a copy from Recent, with no pick. A copy whose files are gone says so and leaves Recent. */
  openCopy: (copyId: string) => Promise<void>;
  /** Deletes a copy and its Recent entry. */
  removeCopy: (copyId: string) => Promise<void>;
  /** A pick whose project already has copies (newest first), waiting on "Replace the copy of …?". */
  pendingReplace: { name: string; existing: CopyMeta[] } | null;
  /** Replace refreshes the newest copy; Keep both adds another; cancel changes nothing. */
  resolveReplace: (choice: 'replace' | 'keep-both' | 'cancel') => Promise<void>;
  /** Scaffolds `archcanvas/` in the folder the wizard is showing (the session's), loads it, and lists it in Recent. */
  completeOnboarding: (type: 'blank' | 'agent' | 'template', template?: ArchTemplate) => Promise<void>;
  /** Abandons onboarding: back to the start screen. Recent is kept. */
  cancelOnboarding: () => void;
}

function buildOpenStore(): StoreApi<OpenStoreState> {
  const store = createStore<OpenStoreState>()((set, get) => ({
    recentProjects: loadRecentProjects(),
    pendingAccess: null,
    error: null,
    errorCard: false,
    pendingReplace: null,

    open: async () => {
      if (get().pendingAccess) return;
      // Both failures go: a save that failed is cleared by the next Open, as it always was.
      // The message goes; where the next one shows (`errorCard`) stays until a load starts, as the session's `status` did.
      if (get().error) set({ error: null });
      if (currentSession().file.getState().error) currentSession().file.setState({ error: null });
      // Without folder access, Open… copies a folder to view. The input shows in this call, while the click or
      // key press still allows it; the folder arrives in `pickCopy`.
      if (!isDirectoryPickerSupported()) {
        _copyPicker?.();
        return;
      }

      set({ pendingAccess: 'picker' });
      let picked: ProjectSource | null;
      try {
        picked = await getFilePicker().pickDirectory();
        if (!picked) return; // user cancelled
        const fs = picked.fs;

        // One project per tab: with one already loaded, the folder opens in a new tab. The picker
        // shows here, where the click was (a new tab can't show one on load); the folder goes over
        // through IndexedDB, as Open Recent's handles do.
        if (currentSession().file.getState().fs !== null && typeof window !== 'undefined' && typeof window.open === 'function') {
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
        set({ error, errorCard: get().errorCard || currentSession().file.getState().fs === null });
        return;
      } finally {
        set({ pendingAccess: null });
      }

      await get().openPickedFolder(picked);
    },

    openPickedFolder: async (source: ProjectSource) => {
      const fs = source.fs;
      set({ error: null, errorCard: false });
      const session = await openInFreshSession(source);

      // Update recents only on successful load (not needs_onboarding), and not for an open another has replaced
      const file = session?.file.getState();
      if (file?.status === 'loaded') {
        const projectName = file.project?.root.data.project?.name ?? 'Unknown';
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
      if (get().pendingAccess) return;
      set({ pendingAccess: 'permission', error: null });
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
        if (currentSession().file.getState().fs !== null) {
          // Project loaded — open in new tab
          window.open(
            `${window.location.origin}${window.location.pathname}?recent=${encodeURIComponent(path)}`,
            '_blank',
          );
        } else {
          // No project — load in-place
          const { WebFileSystem } = await import('../platform/webFileSystem');
          await get().reopenFolder(localFolderSource(new WebFileSystem(handle)));
        }
      } catch {
        set({ error: 'Failed to open recent project.' });
      } finally {
        set({ pendingAccess: null });
      }
    },

    reopenFolder: async (source) => {
      set({ error: null, errorCard: false });
      await openInFreshSession(source);
    },

    addRecent: (entry) => set({ recentProjects: addToRecent(get().recentProjects, entry) }),

    removeRecent: (path) => set({ recentProjects: removeFromRecent(get().recentProjects, path) }),

    reportLoadFailure: (message) => set({ error: message, errorCard: true }),

    dismissError: () => set({ error: null, errorCard: false }),

    pickCopy: async (files) => {
      let picked: PickedCopy;
      try {
        const { selectProjectFiles } = await import('./snapshot');
        const selection = await selectProjectFiles(files);
        if (!selection.ok) {
          reportCopyFailure(selection.reason);
          return;
        }
        picked = selection;
        const existing = await (await snapshotStore()).findByName(picked.name);
        if (existing.length > 0) {
          _pendingPick = picked;
          set({ pendingReplace: { name: picked.name, existing } });
          return;
        }
      } catch (err) {
        // After an update the banner explains it (AppUpdatedBanner).
        if (useUiStore.getState().appUpdated) return;
        reportCopyFailure(copyFailure(err));
        return;
      }
      await copyAndOpen(picked, null);
    },

    resolveReplace: async (choice) => {
      const pending = get().pendingReplace;
      const picked = _pendingPick;
      // Cleared before anything else, so the prompt closes once, whatever the choice.
      _pendingPick = null;
      set({ pendingReplace: null });
      if (!pending || !picked || choice === 'cancel') return;
      // Copies of one name are listed newest first; Replace refreshes the newest, the one the prompt names.
      await copyAndOpen(picked, choice === 'replace' ? pending.existing[0].id : null);
    },

    openCopy: async (copyId) => {
      let store: SnapshotStore;
      let opened: Awaited<ReturnType<SnapshotStore['open']>>;
      try {
        store = await snapshotStore();
        opened = await store.open(copyId);
      } catch (err) {
        if (useUiStore.getState().appUpdated) return;
        reportCopyFailure(`Couldn't open the copy: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!opened.ok) {
        get().removeRecent(copyPath(copyId));
        // What is left of it (its record, or files the browser kept) goes too. Failing that changes nothing
        // the person sees: the copy is gone either way.
        await store.remove(copyId).catch((err: unknown) => console.error('[openStore] Removing a gone copy failed:', err));
        reportCopyFailure(COPY_GONE_TEXT);
        return;
      }
      await openInFreshSession(opened.source);
    },

    removeCopy: async (copyId) => {
      try {
        await (await snapshotStore()).remove(copyId);
      } catch (err) {
        if (useUiStore.getState().appUpdated) return;
        // The entry stays, so removing can be tried again.
        set({ error: `Couldn't remove the copy: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
      get().removeRecent(copyPath(copyId));
    },

    completeOnboarding: async (type, template) => {
      // The wizard's session, which the project goes on in: the open that found no project made it (R2).
      const session = currentSession();
      const file = session.file;
      const { fs } = file.getState();
      if (!fs) return;
      // Scaffolding writes `archcanvas/`; a view-only source never gets that far.
      if (!session.canEdit().ok) return;

      const name = fs.getName();

      // 0. Never write over someone else's main.yaml: one without the project
      // marker that appeared while the wizard was open is not ours to replace.
      if (!(await isMissingOrEmpty(fs, MAIN_PATH)) && !isProjectManifest(await fs.readFile(MAIN_PATH))) {
        // Another open has replaced the wizard's session since: what shows is that open's.
        if (currentSession() !== session) return;
        // Onboarding's own failure is what shows, not an older page failure.
        toStartScreen(NOT_A_PROJECT_TEXT);
        return;
      }

      // 1. Scaffold archcanvas/
      if (!(await fs.exists(PROJECT_FOLDER))) {
        await fs.mkdir(PROJECT_FOLDER);
      }

      // 2. Write main.yaml
      if (type === 'template' && template) {
        // Template path: write the template's canvas data as main.yaml
        const { applyTemplate } = await import('../core/templates/apply');
        await applyTemplate(fs, template);
      } else if (await isMissingOrEmpty(fs, MAIN_PATH)) {
        // 'blank' and 'agent' never overwrite a main.yaml that has content
        // (a coding agent may have written one while the wizard was open). A
        // missing or whitespace-only file is what openProject routes to the wizard.
        const mainYaml = serializeCanvas({
          apiVersion: PROJECT_API_VERSION,
          project: { name, description: '', version: '1.0.0' },
          nodes: [],
          edges: [],
          entities: [],
        });
        await fs.writeFile(MAIN_PATH, mainYaml);
      }

      // 3. Load the project (bypass onboarding checks — user already chose)
      await file.getState().loadProject(fs);
      // Another open has replaced the wizard's session since: what shows is that open's.
      if (currentSession() !== session) return;
      const { status, error } = file.getState();
      if (status === 'error') {
        toStartScreen(error);
        return;
      }

      // 4. Update recents (only if loaded successfully)
      if (status === 'loaded') {
        const path = fs.getPath() ?? fs.getName();
        get().addRecent({ name, path });
      }
    },

    cancelOnboarding: () => {
      // Recent is the page's and stays, so the start screen still shows history.
      toStartScreen(null);
    },
  }));

  /**
   * Hands `source` to a fresh website session: the swap and the open's start happen in one tick, after every
   * step that can be cancelled or fail, so a failure before here leaves the project on screen. Returns the
   * session once its load has finished; null when another open has replaced it since (the newer open shows),
   * or when its load failed (the start screen shows why, in a fresh session of its own).
   */
  async function openInFreshSession(source: ProjectSource): Promise<Session | null> {
    const session = replaceSession();
    await session.file.getState().openProject(source);
    if (currentSession() !== session) return null;
    const { status, error } = session.file.getState();
    if (status === 'error') {
      toStartScreen(error);
      return null;
    }
    return session;
  }

  /** Back to the start screen, in a fresh session. A failure's message goes to the page's card. */
  function toStartScreen(message: string | null): void {
    replaceSession();
    store.setState(message ? { error: message, errorCard: true } : { error: null, errorCard: false });
  }

  /** The session status `copyAndOpen` replaced with 'loading', for a failure to put back. */
  let statusBeforeCopy: FileStoreState['status'] | null = null;

  /** A copy that can't be made or opened: an open project stays, with the reason in its banner; the start screen shows it. */
  function reportCopyFailure(error: string): void {
    const file = currentSession().file;
    const loaded = file.getState().status === 'loaded';
    // `copyAndOpen` put the start screen in "loading"; the failure ends it, and it never becomes the session's error.
    // What it replaced comes back, not 'idle': with a project still bound, 'idle' would land on the workbench
    // and hide the message, while 'error' routes to the start screen's card.
    if (file.getState().status === 'loading') file.setState({ status: statusBeforeCopy ?? 'idle' });
    store.setState({ error, errorCard: store.getState().errorCard || !loaded });
  }

  /** Makes the copy (over copy `replaceId` when given), lists it in Recent, and opens it. */
  async function copyAndOpen(picked: PickedCopy, replaceId: string | null): Promise<void> {
    const { getState, setState } = currentSession().file;
    // The start screen says it's working; an open project stays on screen until the copy opens.
    // The counter clears a stale page failure, as a load starting does.
    if (getState().status !== 'loaded') {
      statusBeforeCopy = getState().status;
      setState({ status: 'loading', error: null, errorsCleared: getState().errorsCleared + 1 });
    }
    let meta: CopyMeta;
    try {
      const snapshots = await snapshotStore();
      meta = replaceId === null ? await snapshots.create(picked) : await snapshots.replace(replaceId, picked);
    } catch (err) {
      reportCopyFailure(copyFailure(err));
      statusBeforeCopy = null;
      return;
    }
    // Listed as soon as it exists: the entry is the way to reopen, replace or remove it, even if it then fails to open.
    store.getState().addRecent(copyEntry(meta));
    try {
      await store.getState().openCopy(meta.id);
    } finally {
      statusBeforeCopy = null;
    }
  }
  // One failure line used to serve the page and the project, so the newest showed: whatever clears the project's
  // (a load starts or succeeds, a save succeeds) or replaces it (`errorsRaised`) clears the page's. Only the
  // current session's count: each swap moves the watch to the new session, from its own counts. Subscribed on
  // first use, not at import.
  function watchErrors(session: Session): () => void {
    let { errorsCleared, errorsRaised } = session.file.getState();
    return session.file.subscribe((state) => {
      if (state.errorsCleared === errorsCleared && state.errorsRaised === errorsRaised) return;
      errorsCleared = state.errorsCleared;
      errorsRaised = state.errorsRaised;
      const { error, errorCard } = store.getState();
      if (error !== null || errorCard) store.setState({ error: null, errorCard: false });
    });
  }
  let unwatchErrors = watchErrors(currentSession());
  subscribeCurrentSession((next) => {
    unwatchErrors();
    unwatchErrors = watchErrors(next);
  });
  return store;
}

// Built on first use, not at module load: the recent list is read then, so a `setLocalStorage` made
// before it is honoured, and nothing runs at import.
let built: StoreApi<OpenStoreState> | undefined;
const openApi = (): StoreApi<OpenStoreState> => (built ??= buildOpenStore());

/** A store hook, `useX()` or `useX(selector)`, with the store's API attached as statics. */
type BoundStore<T> = {
  (): T;
  <U>(selector: (state: T) => U): U;
} & StoreApi<T>;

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
