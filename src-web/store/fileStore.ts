import { isReferenced } from '../storage/patchCanvases';
import { noteSessionFile, resetSessionFiles } from '../storage/sessionFiles';
import { create } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import type { FilePicker } from '../platform/filePicker';
import { createFilePicker, isDirectoryPickerSupported, isTauriRuntime } from '../platform/filePicker';
import type { Document } from 'yaml';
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
import { useHistoryStore } from './historyStore';
import { useDiskSyncStore } from './diskSyncStore';
import { contentHash } from '../storage/contentHash';
import { persistLastActiveProject } from '../core/lastActiveProject';
import { usePlacementStore } from './placementStore';
import { useBaseStore, declaredBasePath } from './baseStore';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RecentProject {
  name: string;
  path: string;       // fs path (Tauri/Node) or handle name (Web, informational only)
  lastOpened: string;  // ISO timestamp
}

const RECENT_PROJECTS_KEY = 'archcanvas:recentProjects';
const MAX_RECENT_PROJECTS = 5;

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

function addToRecent(
  current: RecentProject[],
  name: string,
  path: string,
): RecentProject[] {
  const entry: RecentProject = {
    name,
    path,
    lastOpened: new Date().toISOString(),
  };
  // Remove existing entry with the same path (dedup)
  const filtered = current.filter((p) => p.path !== path);
  // Add to front, enforce max
  const next = [entry, ...filtered].slice(0, MAX_RECENT_PROJECTS);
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

// ---------------------------------------------------------------------------
// Store definition
// ---------------------------------------------------------------------------

interface FileStoreState {
  project: ResolvedProject | null;
  dirtyCanvases: Set<string>;
  status: 'idle' | 'loading' | 'loaded' | 'needs_onboarding' | 'error';
  error: string | null;
  fs: FileSystem | null;
  recentProjects: RecentProject[];
  /** Absolute filesystem path to the project root. Null until set (Web users must set manually). */
  projectPath: string | null;
  /** Set when the open project's root says `extends: <name>` (patch mode). */
  extendsBase?: string;

  // Existing methods
  openProject: (fs: FileSystem) => Promise<void>;
  initializeEmptyProject: (name?: string) => void;
  saveCanvas: (fs: FileSystem, canvasId: string) => Promise<void>;
  saveAll: (fs: FileSystem) => Promise<void>;
  markDirty: (canvasId: string) => void;
  markClean: (canvasId: string) => void;
  updateCanvasData: (canvasId: string, data: Canvas) => void;
  /** Replace a canvas with the version read from disk. The canvas is clean afterwards. */
  replaceFromDisk: (canvasId: string, data: Canvas, doc: Document, diskHash: string) => void;
  /** Record which disk version the canvas is known against (`undefined` = expected absent). */
  setDiskHash: (canvasId: string, hash: string | undefined) => void;
  /** Drop a canvas whose file is gone, recording why. */
  unloadCanvas: (canvasId: string, issue?: LoadIssue) => void;
  /** Add a canvas read from disk. It is clean, and keeps its `doc` and `diskHash`. */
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
  openRecent: (path: string) => Promise<void>;
  openNewWithTemplate: (templateId: string) => Promise<void>;
  save: () => Promise<void>;
  isDirty: () => boolean;
  completeOnboarding: (type: 'blank' | 'agent' | 'template', template?: import('../core/templates/schema').ArchTemplate) => Promise<void>;
  loadProject: (fs: FileSystem) => Promise<void>;
  /**
   * Abandon onboarding and return to the ProjectGate. Used when the user
   * opened the wrong folder and wants to pick a different project. Because
   * nothing is written to disk until an onboarding option is chosen, this is
   * a pure in-memory reset — no `.archcanvas` cleanup is needed.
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
      const id = byFile.get(`.archcanvas/${node.ref}`);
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
 * The git overlay and a conflict's Compare belong to the project they were computed for:
 * another project turns them off, or a recompute would diff it against the old one's files.
 */
async function endDiffViews(): Promise<void> {
  const { useDiffStore } = await import('./diffStore');
  useDiffStore.getState().clear();
}

export const useFileStore = create<FileStoreState>((set, get) => ({
  project: null,
  dirtyCanvases: new Set(),
  status: 'idle',
  error: null,
  fs: null,
  recentProjects: loadRecentProjects(),
  projectPath: null,
  extendsBase: undefined,

  initializeEmptyProject: (name = 'Untitled Project') => {
    const data: Canvas = {
      project: { name, description: '' },
      nodes: [],
      entities: [],
      edges: [],
    };
    const root: LoadedCanvas = { filePath: '', data, doc: undefined };
    const canvases = new Map<string, LoadedCanvas>();
    canvases.set(ROOT_CANVAS_KEY, root);
    const byFile = new Map([[root.filePath, root]]);
    set({ project: { root, canvases, byFile, errors: [] }, status: 'loaded', dirtyCanvases: new Set(), error: null, extendsBase: undefined });
  },

  openProject: async (fs) => {
    usePlacementStore.getState().reset();
    useBaseStore.getState().reset();
    set({ status: 'loading', error: null });
    try {
      await endDiffViews();
      // Auto-set projectPath from fs if available (Node/Tauri).
      // If null (Web/InMemory), do NOT overwrite — preserve any manually-set path.
      const fsPath = fs.getPath();
      if (fsPath) {
        set({ projectPath: fsPath });
      }

      // 1. Check if .archcanvas/ exists
      const dirExists = await fs.exists('.archcanvas');
      if (!dirExists) {
        set({ fs, status: 'needs_onboarding', error: null });
        return;
      }

      // 2. Check if main.yaml exists
      const fileExists = await fs.exists('.archcanvas/main.yaml');
      if (!fileExists) {
        set({ fs, status: 'needs_onboarding', error: null });
        return;
      }

      // 3. Check if main.yaml has content
      const content = await fs.readFile('.archcanvas/main.yaml');
      if (content.trim() === '') {
        set({ fs, status: 'needs_onboarding', error: null });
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
        set({ fs, status: 'needs_onboarding', error: null });
        return;
      }

      // 5. Load and display
      await get().loadProject(fs);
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

    const sync = useDiskSyncStore.getState();
    const unreadable = () =>
      new Error(`Cannot save ${canvas.filePath}: the file on disk can't be read, so it is not overwritten`);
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
    useHistoryStore.getState().markSavePoint(canvasId);
  },

  saveAll: async (fs) => {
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

    // Update the canvas entry: replace data and clear the stale YAML Document AST
    // so that the next save falls back to plain stringify rather than merging
    // into a stale doc (which could corrupt the output).
    const updatedCanvas: LoadedCanvas = { ...canvas, data, doc: undefined };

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

  replaceFromDisk: (canvasId, data, doc, diskHash) => {
    const { project } = get();
    const canvas = project?.canvases.get(canvasId);
    if (!project || !canvas) return;
    const next: LoadedCanvas = { ...canvas, data, doc, diskHash };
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
    useHistoryStore.getState().forgetCanvas(canvasId);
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
    const entry = { filePath, data, doc: undefined };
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
    // ProjectGate already hides the "Open…" affordance when the browser has no
    // directory picker (non-Chromium web). Without this guard, other entry
    // points into open() — the Cmd/Ctrl+O shortcut, the ?action=open deep
    // link — would still reach the picker, throw, and silently no-op. Make
    // that a deliberate no-op instead of an exception-swallow. Tauri always
    // has its own native picker, so it's exempt from this gate.
    if (!isDirectoryPickerSupported() && !isTauriRuntime()) return;

    // One project per tab/window: if a project is already loaded, open a new tab/window
    if (get().fs !== null && typeof window !== 'undefined') {
      if ('__TAURI_INTERNALS__' in window) {
        // Desktop: create a new Tauri window
        try {
          const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
          new WebviewWindow(`project-${Date.now()}`, {
            url: '/?action=open',
            title: 'ArchCanvas',
            width: 1280,
            height: 800,
          });
        } catch (err) {
          console.error('[fileStore] Failed to create Tauri window:', err);
        }
      } else if (typeof window.open === 'function') {
        // Web: open a new browser tab
        window.open(`${window.location.origin}${window.location.pathname}?action=open`, '_blank');
      }
      return;
    }

    const picker = getFilePicker();
    const fs = await picker.pickDirectory();
    if (!fs) return; // user cancelled

    await get().openProject(fs);

    // Update recents only on successful load (not needs_onboarding)
    if (get().status === 'loaded') {
      const projectName = get().project?.root.data.project?.name ?? 'Unknown';
      const path = fs.getPath() ?? fs.getName();
      set({
        recentProjects: addToRecent(get().recentProjects, projectName, path),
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
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    const hasProject = get().fs !== null;

    // --- Tauri path ---
    if (isTauri) {
      if (hasProject) {
        // Project loaded — open in new window
        try {
          const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
          new WebviewWindow(`project-${Date.now()}`, {
            url: `/?openPath=${encodeURIComponent(path)}`,
            title: 'ArchCanvas',
            width: 1280,
            height: 800,
          });
        } catch (err) {
          console.error('[fileStore] Failed to create Tauri window:', err);
        }
      } else {
        // No project — load in-place
        try {
          const { TauriFileSystem } = await import('../platform/tauriFileSystem');
          const fs = new TauriFileSystem(path);
          await get().openProject(fs);
        } catch (err) {
          set({ error: `Failed to open project: ${err instanceof Error ? err.message : String(err)}` });
        }
      }
      return;
    }

    // --- Web path ---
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
        const fs = new WebFileSystem(handle);
        await get().openProject(fs);
      }
    } catch {
      set({ error: 'Failed to open recent project.' });
    }
  },

  save: async () => {
    const { fs } = get();
    if (!fs) return; // No FileSystem — project guard ensures this is unreachable
    await get().saveAll(fs);

    // Recompute a git diff overlay against the same ref: the saved data may differ from it.
    // A disk compare belongs to a conflict, and ends with it, so it is never recomputed here.
    const { useDiffStore } = await import('./diffStore');
    const { enabled, baselineOwn, baseRef } = useDiffStore.getState();
    if (enabled && baseRef !== 'disk' && baselineOwn.size > 0) {
      useDiffStore.getState().computeFromCanvases(baselineOwn, baseRef);
    }
  },

  openNewWithTemplate: async (templateId: string) => {
    const picker = getFilePicker();
    const fs = await picker.pickDirectory();
    if (!fs) return; // user cancelled

    // Set fs in store so completeOnboarding can use it
    set({ fs, status: 'needs_onboarding' });

    const { getTemplateById } = await import('../core/templates/loader');
    const template = getTemplateById(templateId);
    if (template) {
      await get().completeOnboarding('template', template);
    } else {
      set({
        status: 'error',
        error: `Template "${templateId}" not found.`,
      });
    }
  },

  isDirty: () => {
    return get().dirtyCanvases.size > 0;
  },

  loadProject: async (fs) => {
    // A reload of the project already open (disk sync) keeps its placements; any other project starts clean.
    const sameProject = get().fs === fs;
    if (!sameProject) resetSessionFiles();
    const extendedBefore = get().extendsBase;
    const before = get().project;
    const pathBefore = before ? declaredBasePath(before) : undefined;
    if (!sameProject) {
      usePlacementStore.getState().reset();
      useBaseStore.getState().reset();
      await endDiffViews();
    }
    try {
      const project = await loadProjectFile(fs);
      try {
        // Every file already under `.archcanvas`, loaded or not: a new file must not take one.
        for (const e of await fs.listEntries('.archcanvas')) noteSessionFile(e.name);
      } catch {
        // An unreadable listing only means no names are known to be taken.
      }
      set({ project, fs, status: 'loaded', dirtyCanvases: new Set(), extendsBase: project.extends });

      // The base loads in the background: the project opens even when the base is slow or unreachable.
      // A reload of the same project keeps a ready base unless `extends` or the base's declared path
      // changed, and tries again, quietly, a base that isn't ready.
      const base = useBaseStore.getState();
      if (!project.extends) {
        if (extendedBefore) base.reset();
      } else if (
        base.status === 'idle'
        || extendedBefore !== project.extends
        || pathBefore !== declaredBasePath(project)
      ) {
        void base.load();
      } else if (base.status !== 'ready') {
        void base.reload();
      }

      // Persist last active project for Tauri startup restore
      persistLastActiveProject(get().projectPath);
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
    // memory — .archcanvas is created lazily in completeOnboarding().
    set({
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

    const name = fs.getName();

    // 1. Scaffold .archcanvas/
    if (!(await fs.exists('.archcanvas'))) {
      await fs.mkdir('.archcanvas');
    }

    // 2. Write main.yaml
    if (type === 'template' && template) {
      // Template path: write the template's canvas data as main.yaml
      const { applyTemplate } = await import('../core/templates/apply');
      await applyTemplate(fs, template);
    } else if (await isMissingOrEmpty(fs, '.archcanvas/main.yaml')) {
      // 'blank' and 'agent' never overwrite a main.yaml that has content
      // (a coding agent may have written one while the wizard was open). A
      // missing or whitespace-only file is what openProject routes to the wizard.
      const mainYaml = serializeCanvas({
        project: { name, description: '', version: '1.0.0' },
        nodes: [],
        edges: [],
        entities: [],
      });
      await fs.writeFile('.archcanvas/main.yaml', mainYaml);
    }

    // 3. Load the project (bypass onboarding checks — user already chose)
    await get().loadProject(fs);

    // 4. Update recents (only if loaded successfully)
    if (get().status === 'loaded') {
      const path = fs.getPath() ?? fs.getName();
      set({ recentProjects: addToRecent(get().recentProjects, name, path) });
    }
  },
}));

exposeStore(useFileStore);
