import { isReferenced } from '../storage/patchCanvases';
import { filesOnDisk, noteSessionFile, resetSessionFiles } from '../storage/sessionFiles';
import { createStore, type StoreApi } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import type { ProjectSource } from '../platform/projectSource';
import {
  localFolderSource,
  NO_PROJECT_TEXT,
  NOT_A_PROJECT_TEXT,
  PROJECT_FOLDER_PICKED_TEXT,
  VIEW_ONLY_TEXT,
} from '../platform/projectSource';
import { projectWritable } from './editGate';
import type { FilePicker } from '../platform/filePicker';
import type { CopyMeta, Selection, SnapshotStore } from '../shell/snapshot';
import { createFilePicker, isDirectoryPickerSupported } from '../platform/filePicker';
import { useUiStore } from './uiStore';
import { PatchCanvas, type Canvas } from '../types';
import {
  loadProject as loadProjectFile,
  saveCanvas as saveCanvasToFile,
  ROOT_CANVAS_KEY,
  type LoadedCanvas,
  type LoadIssue,
  type ResolvedProject,
} from '../storage/fileResolver';
import { parseCanvas, serializeCanvas } from '../storage/yamlCodec';
import { contentHash } from '../storage/contentHash';
import { declaredBaseEntry, pinIdentity } from './baseStore';
import { useRegistryStore } from './registryStore';
import { settleWithin } from '../lib/settleWithin';
import { loadNodeFonts } from '../lib/nodeFonts';
import { PROJECT_FOLDER, MAIN_PATH, projectPath, isProjectManifest, PROJECT_API_VERSION } from '../core/projectFolder';
import type { Session } from '@/session';
import { sessionStore } from '@/session/bridge';

// ---------------------------------------------------------------------------
// Types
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

/** Opening a copy whose files the browser has cleared. */
export const COPY_GONE_TEXT = 'This copy is gone — pick the folder again';
/** Copying a project with the site's storage full. */
export const COPY_NO_SPACE_TEXT =
  "There isn't enough storage for this copy. Remove a copy from Recent, then pick the folder again.";
/** Copying a project in a browser that gives the site no private storage, as in a private window. */
export const COPY_PRIVATE_WINDOW_TEXT =
  "This browser can't keep a copy in a private window. Open ArchCanvas in a normal window and pick the folder again.";

// ---------------------------------------------------------------------------
// localStorage helpers (safe for SSR / Node / test environments)
// ---------------------------------------------------------------------------

let _localStorage: Storage | null = null;

/** Allow tests to inject a mock localStorage */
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

const copyPath = (copyId: string) => `copy:${copyId}`;

function copyEntry(meta: CopyMeta): Omit<RecentProject, 'lastOpened'> {
  return { name: meta.name, path: copyPath(meta.id), kind: 'copy', copyId: meta.id, copiedAt: meta.copiedAt };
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
    const { browserSnapshotStore } = await import('../shell/snapshot');
    _snapshotStore ??= browserSnapshotStore();
  }
  return _snapshotStore;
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

export interface FileStoreState {
  project: ResolvedProject | null;
  dirtyCanvases: Set<string>;
  status: 'idle' | 'loading' | 'loaded' | 'needs_onboarding' | 'error';
  error: string | null;
  /** Where the open project comes from. `fs` is always `source?.fs`. Read `source.capabilities` at the moment of use. */
  source: ProjectSource | null;
  fs: FileSystem | null;
  recentProjects: RecentProject[];
  /** Absolute filesystem path to the project root. Null until set (Web users must set manually). */
  projectPath: string | null;
  /** Set when the open project's root says `extends: <name>` (patch mode). */
  extendsBase?: string;

  // Existing methods
  openProject: (source: ProjectSource) => Promise<void>;
  initializeEmptyProject: (name?: string) => void;
  saveCanvas: (fs: FileSystem, canvasId: string) => Promise<void>;
  saveAll: (fs: FileSystem) => Promise<void>;
  markDirty: (canvasId: string) => void;
  markClean: (canvasId: string) => void;
  updateCanvasData: (canvasId: string, data: Canvas) => void;
  /** Replace a canvas with the version read from disk. The canvas is clean afterwards. */
  replaceFromDisk: (canvasId: string, data: Canvas, diskHash: string) => void;
  /** Record which disk version the canvas is known against (`undefined` = expected absent). */
  setDiskHash: (canvasId: string, hash: string | undefined) => void;
  /** Drop a canvas whose file is gone, recording why. */
  unloadCanvas: (canvasId: string, issue?: LoadIssue) => void;
  /** Add a canvas read from disk. It is clean, and keeps its `diskHash`. */
  addLoadedCanvas: (canvasId: string, canvas: LoadedCanvas) => void;
  /** Rewrite the project's load issues. */
  updateErrors: (update: (errors: LoadIssue[]) => LoadIssue[]) => void;
  getCanvas: (canvasId: string) => LoadedCanvas | undefined;
  getRootCanvas: () => LoadedCanvas | undefined;

  /** Register a new canvas (subsystem) in the project's canvas map. */
  registerCanvas: (
    canvasId: string,
    filePath: string,
    data: Canvas,
  ) => { ok: true } | { ok: false; error: { code: 'CANVAS_ALREADY_EXISTS'; canvasId: string } };

  // New persistence methods (UI-only — CLI never calls these)
  open: () => Promise<void>;
  /** What a successful Open does once the folder is chosen: load it, list it in recents, keep its handle. */
  openPickedFolder: (source: ProjectSource) => Promise<void>;
  openRecent: (path: string) => Promise<void>;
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
  save: () => Promise<void>;
  isDirty: () => boolean;
  completeOnboarding: (type: 'blank' | 'agent' | 'template', template?: import('../core/templates/schema').ArchTemplate) => Promise<void>;
  /** Reload path keeps its signature; `openProject` passes `source` so it lands in the same `set` as `fs`. */
  loadProject: (fs: FileSystem, source?: ProjectSource) => Promise<void>;
  /**
   * Abandon onboarding and return to the ProjectGate. Used when the user
   * opened the wrong folder and wants to pick a different project. Because
   * nothing is written to disk until an onboarding option is chosen, this is
   * a pure in-memory reset — no `archcanvas` cleanup is needed.
   */
  cancelOnboarding: () => void;
}

// Expose store on window for E2E test access (Playwright can't import bundled modules)
const exposeStore = (store: unknown) => {
  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__archcanvas_fileStore__ = store;
  }
};

/** `project` with one canvas swapped for `next`, keeping `root` and `byFile` in sync. */
function withCanvas(project: ResolvedProject, canvasId: string, next: LoadedCanvas): ResolvedProject {
  const canvases = new Map(project.canvases);
  canvases.set(canvasId, next);
  const byFile = new Map(project.byFile);
  byFile.set(next.filePath, next);
  return { ...project, root: canvasId === ROOT_CANVAS_KEY ? next : project.root, canvases, byFile };
}

/** A marked `main.yaml` at the top: `fs` is a project's own `archcanvas` folder, not the folder that holds it. */
async function isProjectFolderItself(fs: FileSystem): Promise<boolean> {
  try {
    return (await fs.exists('main.yaml')) && isProjectManifest(await fs.readFile('main.yaml'));
  } catch {
    return false;
  }
}

/** True when `path` does not exist or holds only whitespace. */
async function isMissingOrEmpty(fs: FileSystem, path: string): Promise<boolean> {
  if (!(await fs.exists(path))) return true;
  return (await fs.readFile(path)).trim() === '';
}

/** The text on disk, or undefined when the file is absent or unreadable. */
async function readDiskVersion(fs: FileSystem, path: string): Promise<string | undefined> {
  // Some stub filesystems return '' for every path, so absence is decided by exists().
  try {
    if (!(await fs.exists(path))) return undefined;
    return await fs.readFile(path);
  } catch {
    return undefined;
  }
}

/**
 * Canvases never written to disk that a `ref` names. They are saved even when clean (an
 * empty patch left by an undone first edit), so the ref never points at a missing file.
 */
export function neverWrittenReferenced(project: ResolvedProject | null | undefined): string[] {
  const out: string[] = [];
  if (!project) return out;
  for (const [canvasId, canvas] of project.canvases) {
    if (canvas.diskHash === undefined && canvas.filePath !== '' && isReferenced(project, canvas.filePath)) out.push(canvasId);
  }
  return out;
}

/**
 * The never-written canvases that `canvasId` reaches through refs, directly or through other
 * never-written canvases: what must be written with it so none of its refs dangles. A canvas
 * only an unsaved canvas references is not reached.
 */
export function neverWrittenReachableFrom(project: ResolvedProject | null | undefined, canvasId: string): string[] {
  const out: string[] = [];
  const start = project?.canvases.get(canvasId);
  if (!project || !start) return out;
  const byFile = new Map([...project.canvases].map(([id, c]) => [c.filePath, id] as const));
  const seen = new Set<string>([canvasId]);
  const queue = [start];
  while (queue.length > 0) {
    const canvas = queue.shift()!;
    for (const node of canvas.data.nodes ?? []) {
      if (!('ref' in node) || typeof node.ref !== 'string') continue;
      const id = byFile.get(projectPath(node.ref));
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      const child = project.canvases.get(id)!;
      if (child.diskHash === undefined && child.filePath !== '') {
        out.push(id);
        queue.push(child);
      }
    }
  }
  return out;
}

/**
 * How long opening a project waits for its own types (`archcanvas/nodedefs/`). After that it opens
 * with the built-ins, and the project's types replace them when they arrive.
 */
export const TYPE_LOAD_WAIT_MS = 2000;

/**
 * Loads the project's own types, waiting at most TYPE_LOAD_WAIT_MS for them to be shown; the
 * lockfile written after that and the registry's follow-up work go on without the open. A load that
 * fails doesn't stop the open: the project opens with the built-ins, as it does after the limit.
 */
function loadOwnTypes(fs: FileSystem): Promise<void> {
  let published!: () => void;
  const shown = new Promise<void>((resolve) => (published = resolve));
  const load = useRegistryStore.getState().initialize(fs, published);
  load.catch((err: unknown) => console.error("[fileStore] Loading the project's own types failed:", err));
  return settleWithin(Promise.race([shown, load]), TYPE_LOAD_WAIT_MS);
}

/**
 * The git overlay and a conflict's Compare belong to the project they were computed for:
 * another project turns them off, or a recompute would diff it against the old one's files.
 */
async function endDiffViews(session: Session): Promise<void> {
  session.diff.getState().clear();
}

/** A copy that can't be made or opened: an open project stays, with the reason in its banner; the start screen shows it. */
function reportCopyFailure(session: Session, error: string): void {
  const file = session.file;
  file.setState(file.getState().status === 'loaded' ? { error } : { status: 'error', error });
}

/** Makes the copy (over copy `replaceId` when given), lists it in Recent, and opens it. */
async function copyAndOpen(session: Session, picked: PickedCopy, replaceId: string | null): Promise<void> {
  const { getState, setState } = session.file;
  // The start screen says it's working; an open project stays on screen until the copy opens.
  if (getState().status !== 'loaded') setState({ status: 'loading', error: null });
  let meta: CopyMeta;
  try {
    const store = await snapshotStore();
    meta = replaceId === null ? await store.create(picked) : await store.replace(replaceId, picked);
  } catch (err) {
    reportCopyFailure(session, copyFailure(err));
    return;
  }
  // Listed as soon as it exists: the entry is the way to reopen, replace or remove it, even if it then fails to open.
  setState({ recentProjects: addToRecent(getState().recentProjects, copyEntry(meta)) });
  await getState().openCopy(meta.id);
}

export function createFileStore(session: Session): StoreApi<FileStoreState> {
  return createStore<FileStoreState>()((set, get) => ({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
    source: null,
    fs: null,
    recentProjects: loadRecentProjects(),
    pendingReplace: null,
    projectPath: null,
    extendsBase: undefined,

    initializeEmptyProject: (name = 'Untitled Project') => {
      const data: Canvas = {
        project: { name, description: '' },
        nodes: [],
        entities: [],
        edges: [],
      };
      const root: LoadedCanvas = { filePath: '', data };
      const canvases = new Map<string, LoadedCanvas>();
      canvases.set(ROOT_CANVAS_KEY, root);
      const byFile = new Map([[root.filePath, root]]);
      set({ project: { root, canvases, byFile, errors: [] }, status: 'loaded', dirtyCanvases: new Set(), error: null, extendsBase: undefined });
    },

    openProject: async (source) => {
      const { fs } = source;
      session.placement.getState().reset();
      session.base.getState().reset();
      set({ status: 'loading', error: null });
      try {
        await endDiffViews(session);
        // Auto-set projectPath from fs if available (Node).
        // If null (Web/InMemory), do NOT overwrite — preserve any manually-set path.
        const fsPath = fs.getPath();
        if (fsPath) {
          set({ projectPath: fsPath });
        }

        // A folder with no project asks the writer to scaffold one; a source that can't be written has none to offer.
        // Capabilities are read here, at the moment of use. Onboarding inside a project's own folder would put a
        // second project in it, so that pick is refused.
        const noProject = async () => {
          if (await isProjectFolderItself(fs)) set({ status: 'error', error: PROJECT_FOLDER_PICKED_TEXT });
          else if (source.capabilities.write) set({ source, fs, status: 'needs_onboarding', error: null });
          else set({ status: 'error', error: NO_PROJECT_TEXT });
        };

        // 1. Check if archcanvas/ exists
        const dirExists = await fs.exists(PROJECT_FOLDER);
        if (!dirExists) {
          await noProject();
          return;
        }

        // 2. Check if main.yaml exists
        const fileExists = await fs.exists(MAIN_PATH);
        if (!fileExists) {
          await noProject();
          return;
        }

        // 3. Check if main.yaml has content
        const content = await fs.readFile(MAIN_PATH);
        if (content.trim() === '') {
          await noProject();
          return;
        }
        // Someone else's file: onboarding's template path would overwrite it.
        if (!isProjectManifest(content)) {
          set({ status: 'error', error: NOT_A_PROJECT_TEXT });
          return;
        }

        // 4. Check if canvas is empty (no nodes, edges, or entities)
        // An extending root may hold typeless patch entries the strict schema rejects.
        let data;
        try {
          ({ data } = parseCanvas(content));
        } catch (strictErr) {
          const lenient = parseCanvas(content, PatchCanvas).data;
          if (!lenient.extends) throw strictErr;
          data = lenient;
        }
        // A root that extends another project is never empty, even with no entries of its own:
        // it may hold only `extends`, `trustLevels` or `default`, and onboarding would overwrite it.
        if (!data.extends && !data.nodes?.length && !data.edges?.length && !data.entities?.length) {
          await noProject();
          return;
        }

        // 5. Load and display
        await get().loadProject(fs, source);
      } catch (err) {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    saveCanvas: async (fs, canvasId) => {
      const { project, dirtyCanvases } = get();
      const canvas = project?.canvases.get(canvasId);
      if (!canvas) return;

      const sync = session.diskSync.getState();
      const unreadable = () =>
        new Error(`Cannot save ${canvas.filePath}: the file on disk can't be read, so it is not overwritten`);
      if (!projectWritable()) throw new Error(VIEW_ONLY_TEXT);
      if (sync.readOnly.has(canvasId)) throw unreadable();

      // An in-memory project with no file (filePath '') has nothing on disk to clash with.
      if (canvas.filePath !== '') {
        const onDisk = await readDiskVersion(fs, canvas.filePath);
        const diskHash = onDisk === undefined ? undefined : contentHash(onDisk);
        if (diskHash !== canvas.diskHash) {
          const disk = onDisk === undefined ? null : { content: onDisk, hash: diskHash! };
          if (sync.raise(canvasId, canvas.filePath, disk) === 'read-only') throw unreadable();
          throw new Error(
            `File changed on disk: ${canvas.filePath} was ${onDisk === undefined ? 'deleted' : 'modified'} outside the app`,
          );
        }
      }

      const written = await saveCanvasToFile(fs, canvas, project?.extends ? PatchCanvas : undefined);
      noteSessionFile(canvas.filePath);
      get().setDiskHash(canvasId, written);
      const next = new Set(dirtyCanvases);
      next.delete(canvasId);
      set({ dirtyCanvases: next });

      // Record the current history version as the save point so that
      // undo back to this state correctly clears the dirty flag.
      session.history.getState().markSavePoint(canvasId);
    },

    saveAll: async (fs) => {
      // A view-only project has nothing dirty to save; refusing here keeps `saveCanvas`'s refusal from becoming a banner.
      if (!projectWritable()) return;
      set({ error: null }); // a save that succeeds clears the last one's failure
      const { dirtyCanvases, project } = get();
      const errors: Array<{ canvasId: string; error: string }> = [];

      const toSave = new Set(dirtyCanvases);
      for (const canvasId of neverWrittenReferenced(project)) toSave.add(canvasId);

      for (const canvasId of toSave) {
        try {
          await get().saveCanvas(fs, canvasId);
        } catch (err) {
          errors.push({
            canvasId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (errors.length > 0) {
        const summary = errors.map((e) => `${e.canvasId}: ${e.error}`).join('; ');
        set({ error: `Failed to save: ${summary}` });
      }
    },

    markDirty: (canvasId) => {
      const next = new Set(get().dirtyCanvases);
      next.add(canvasId);
      set({ dirtyCanvases: next });
    },

    markClean: (canvasId) => {
      const next = new Set(get().dirtyCanvases);
      next.delete(canvasId);
      set({ dirtyCanvases: next });
    },

    updateCanvasData: (canvasId, data) => {
      const { project } = get();
      if (!project) return;

      const canvas = project.canvases.get(canvasId);
      if (!canvas) return;

      const updatedCanvas: LoadedCanvas = { ...canvas, data };

      // Clone the Map and rebuild the project object so Zustand's shallow
      // equality check detects the change and triggers a re-render.
      const nextCanvases = new Map(project.canvases);
      nextCanvases.set(canvasId, updatedCanvas);
      const nextByFile = new Map(project.byFile);
      nextByFile.set(updatedCanvas.filePath, updatedCanvas);

      // Keep project.root in sync when the root canvas is updated.
      const nextRoot = canvasId === ROOT_CANVAS_KEY ? updatedCanvas : project.root;

      const nextDirty = new Set(get().dirtyCanvases);
      nextDirty.add(canvasId);
      set({
        project: { ...project, root: nextRoot, canvases: nextCanvases, byFile: nextByFile },
        dirtyCanvases: nextDirty,
      });
    },

    replaceFromDisk: (canvasId, data, diskHash) => {
      const { project } = get();
      const canvas = project?.canvases.get(canvasId);
      if (!project || !canvas) return;
      const next: LoadedCanvas = { ...canvas, data, diskHash };
      const nextDirty = new Set(get().dirtyCanvases);
      nextDirty.delete(canvasId);
      set({ project: withCanvas(project, canvasId, next), dirtyCanvases: nextDirty });
    },

    setDiskHash: (canvasId, hash) => {
      const { project } = get();
      const canvas = project?.canvases.get(canvasId);
      if (!project || !canvas) return;
      set({ project: withCanvas(project, canvasId, { ...canvas, diskHash: hash }) });
    },

    unloadCanvas: (canvasId, issue) => {
      const { project } = get();
      const canvas = project?.canvases.get(canvasId);
      if (!project || !canvas) return;
      const canvases = new Map(project.canvases);
      canvases.delete(canvasId);
      const byFile = new Map(project.byFile);
      byFile.delete(canvas.filePath);
      const nextDirty = new Set(get().dirtyCanvases);
      nextDirty.delete(canvasId);
      session.history.getState().forgetCanvas(canvasId);
      set({
        project: { ...project, canvases, byFile, errors: issue ? [...project.errors, issue] : project.errors },
        dirtyCanvases: nextDirty,
      });
    },

    addLoadedCanvas: (canvasId, canvas) => {
      const { project } = get();
      if (!project) return;
      set({ project: withCanvas(project, canvasId, canvas) });
    },

    updateErrors: (update) => {
      const { project } = get();
      if (!project) return;
      set({ project: { ...project, errors: update(project.errors) } });
    },

    getCanvas: (canvasId) => {
      return get().project?.canvases.get(canvasId);
    },

    getRootCanvas: () => {
      return get().project?.root;
    },

    registerCanvas: (canvasId, filePath, data) => {
      const { project } = get();
      if (!project || project.canvases.has(canvasId)) {
        return { ok: false, error: { code: 'CANVAS_ALREADY_EXISTS' as const, canvasId } };
      }

      noteSessionFile(filePath);
      const entry = { filePath, data };
      const nextCanvases = new Map(project.canvases);
      nextCanvases.set(canvasId, entry);
      const nextByFile = new Map(project.byFile);
      nextByFile.set(filePath, entry);

      const nextDirty = new Set(get().dirtyCanvases);
      nextDirty.add(canvasId);

      set({
        project: { ...project, canvases: nextCanvases, byFile: nextByFile },
        dirtyCanvases: nextDirty,
      });

      return { ok: true };
    },

    // -----------------------------------------------------------------------
    // Persistence UI methods (C7)
    // -----------------------------------------------------------------------

    open: async () => {
      if (get().error) set({ error: null });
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
        if (get().fs !== null && typeof window !== 'undefined' && typeof window.open === 'function') {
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
        set(get().fs !== null ? { error } : { status: 'error', error });
        return;
      }

      await get().openPickedFolder(picked);
    },

    openPickedFolder: async (source: ProjectSource) => {
      const fs = source.fs;
      await get().openProject(source);

      // Update recents only on successful load (not needs_onboarding)
      if (get().status === 'loaded') {
        const projectName = get().project?.root.data.project?.name ?? 'Unknown';
        const path = fs.getPath() ?? fs.getName();
        set({
          recentProjects: addToRecent(get().recentProjects, { name: projectName, path }),
        });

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
      const hasProject = get().fs !== null;

      try {
        const { getHandle, requestHandlePermission } = await import('../platform/handleStore');
        const handle = await getHandle(path);
        if (!handle) {
          // Handle expired or deleted — remove from recents
          const recents = get().recentProjects.filter((r) => r.path !== path);
          persistRecentProjects(recents);
          set({ recentProjects: recents, error: 'Project no longer accessible. Removed from recents.' });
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
          await get().openProject(localFolderSource(new WebFileSystem(handle)));
        }
      } catch {
        set({ error: 'Failed to open recent project.' });
      }
    },

    pickCopy: async (files) => {
      let picked: PickedCopy;
      try {
        const { selectProjectFiles } = await import('../shell/snapshot');
        const selection = await selectProjectFiles(files);
        if (!selection.ok) {
          reportCopyFailure(session, selection.reason);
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
        reportCopyFailure(session, copyFailure(err));
        return;
      }
      await copyAndOpen(session, picked, null);
    },

    resolveReplace: async (choice) => {
      const pending = get().pendingReplace;
      const picked = _pendingPick;
      // Cleared before anything else, so the prompt closes once, whatever the choice.
      _pendingPick = null;
      set({ pendingReplace: null });
      if (!pending || !picked || choice === 'cancel') return;
      // Copies of one name are listed newest first; Replace refreshes the newest, the one the prompt names.
      await copyAndOpen(session, picked, choice === 'replace' ? pending.existing[0].id : null);
    },

    openCopy: async (copyId) => {
      let store: SnapshotStore;
      let opened: Awaited<ReturnType<SnapshotStore['open']>>;
      try {
        store = await snapshotStore();
        opened = await store.open(copyId);
      } catch (err) {
        if (useUiStore.getState().appUpdated) return;
        reportCopyFailure(session, `Couldn't open the copy: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!opened.ok) {
        set({ recentProjects: removeFromRecent(get().recentProjects, copyPath(copyId)) });
        // What is left of it (its record, or files the browser kept) goes too. Failing that changes nothing
        // the person sees: the copy is gone either way.
        await store.remove(copyId).catch((err: unknown) => console.error('[fileStore] Removing a gone copy failed:', err));
        reportCopyFailure(session, COPY_GONE_TEXT);
        return;
      }
      await get().openProject(opened.source);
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
      set({ recentProjects: removeFromRecent(get().recentProjects, copyPath(copyId)) });
    },

    save: async () => {
      const { fs } = get();
      if (!fs) return; // No FileSystem — project guard ensures this is unreachable
      if (!projectWritable()) return;
      await get().saveAll(fs);

      // Recompute a git diff overlay against the same ref: the saved data may differ from it.
      // A disk compare belongs to a conflict, and ends with it, so it is never recomputed here.
      const { enabled, baselineOwn, baseRef } = session.diff.getState();
      if (enabled && baseRef !== 'disk' && baselineOwn.size > 0) {
        session.diff.getState().computeFromCanvases(baselineOwn, baseRef);
      }
    },

    isDirty: () => {
      return get().dirtyCanvases.size > 0;
    },

    loadProject: async (fs, source) => {
      // A reload of the project already open (disk sync) keeps its placements; any other project starts clean.
      const sameProject = get().fs === fs;
      // A reload also keeps its types, so an outside edit never brings back the loading screen.
      // Any other open shows the project only once its own types and the fonts its nodes are set
      // in have loaded: the canvas is measured, and the opening fit framed, from final sizes.
      const typesLoaded = sameProject && get().status === 'loaded';
      const nodeFonts = typesLoaded ? undefined : loadNodeFonts();
      if (!sameProject) resetSessionFiles();
      const extendedBefore = get().extendsBase;
      const before = get().project;
      const pinBefore = before ? pinIdentity(declaredBaseEntry(before)) : undefined;
      if (!sameProject) {
        session.placement.getState().reset();
        session.base.getState().reset();
        await endDiffViews(session);
      }
      try {
        const project = await loadProjectFile(fs);
        // Every file already under `archcanvas`, loaded or not: a new file must not take one.
        for (const name of await filesOnDisk(fs)) noteSessionFile(name);
        if (!typesLoaded) await Promise.all([loadOwnTypes(fs), nodeFonts]);
        set({ project, ...(source ? { source } : {}), fs, status: 'loaded', dirtyCanvases: new Set(), extendsBase: project.extends, error: null });

        // The base loads in the background: the project opens even when the base is slow or unreachable.
        // A reload of the same project keeps a ready base unless `extends` or the base's pin changed
        // (a new `rev` is a new commit to download), and tries again, quietly, a base that isn't ready.
        const base = session.base.getState();
        if (!project.extends) {
          if (extendedBefore) base.reset();
        } else if (
          base.status === 'idle'
          || extendedBefore !== project.extends
          || pinBefore !== pinIdentity(declaredBaseEntry(project))
        ) {
          void base.load();
        } else if (base.status !== 'ready') {
          void base.reload();
        }
      } catch (err) {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    cancelOnboarding: () => {
      // Return to the ProjectGate (App renders it whenever fs === null).
      // recentProjects is deliberately preserved so the gate still shows
      // history. No disk cleanup: the misclicked folder was only bound in
      // memory — archcanvas is created lazily in completeOnboarding().
      set({
        source: null,
        fs: null,
        status: 'idle',
        projectPath: null,
        error: null,
        project: null,
        extendsBase: undefined,
        dirtyCanvases: new Set(),
      });
    },

    completeOnboarding: async (type, template) => {
      const { fs } = get();
      if (!fs) return;
      // Scaffolding writes `archcanvas/`; a view-only source never gets that far.
      if (!projectWritable()) return;

      const name = fs.getName();

      // 0. Never write over someone else's main.yaml: one without the project
      // marker that appeared while the wizard was open is not ours to replace.
      if (!(await isMissingOrEmpty(fs, MAIN_PATH)) && !isProjectManifest(await fs.readFile(MAIN_PATH))) {
        set({ status: 'error', error: NOT_A_PROJECT_TEXT });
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
      await get().loadProject(fs);

      // 4. Update recents (only if loaded successfully)
      if (get().status === 'loaded') {
        const path = fs.getPath() ?? fs.getName();
        set({ recentProjects: addToRecent(get().recentProjects, { name, path }) });
      }
    },
  }));
}

export const useFileStore = sessionStore('file');

exposeStore(useFileStore);
