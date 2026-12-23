import { isReferenced } from '../storage/patchCanvases';
import { filesOnDisk, noteSessionFile, resetSessionFiles } from '../storage/sessionFiles';
import { createStore, type StoreApi } from 'zustand';
import type { FileSystem } from '../platform/fileSystem';
import type { ProjectSource } from '../platform/projectSource';
import {
  NO_PROJECT_TEXT,
  NOT_A_PROJECT_TEXT,
  PROJECT_FOLDER_PICKED_TEXT,
  VIEW_ONLY_TEXT,
} from '../platform/projectSource';
import { projectWritable } from './editGate';
import { gatedFileSystem, type GatedFileSystem } from '../platform/writeGate';
import { PatchCanvas, type Canvas } from '../types';
import {
  loadProject as loadProjectFile,
  saveCanvas as saveCanvasToFile,
  ROOT_CANVAS_KEY,
  type LoadedCanvas,
  type LoadIssue,
  type ResolvedProject,
} from '../storage/fileResolver';
import { parseCanvas } from '../storage/yamlCodec';
import { contentHash } from '../storage/contentHash';
import { declaredBaseEntry, pinIdentity } from './baseStore';
import { settleWithin } from '../lib/settleWithin';
import { loadNodeFonts } from '../lib/nodeFonts';
import { PROJECT_FOLDER, MAIN_PATH, projectPath, isProjectManifest } from '../core/projectFolder';
import type { Session } from '@/session';
import { sessionStore } from '@/session/bridge';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Store definition
// ---------------------------------------------------------------------------

export interface FileStoreState {
  project: ResolvedProject | null;
  dirtyCanvases: Set<string>;
  status: 'idle' | 'loading' | 'loaded' | 'needs_onboarding' | 'error';
  error: string | null;
  /**
   * Counts each time the session clears its own `error` (a load starts or succeeds, a save succeeds, onboarding
   * is cancelled). The page clears what it shows when it changes: one failure line served both, once.
   */
  errorsCleared: number;
  /** Counts each time the session sets its own `error`; the page clears what it shows then, so the newest failure shows. */
  errorsRaised: number;
  /**
   * Where the open project comes from. `fs` is always `source?.fs`: the session's write gate over the source's
   * files, built once when they are opened. Read `source.capabilities` at the moment of use.
   */
  source: ProjectSource | null;
  fs: FileSystem | null;
  /** Absolute filesystem path to the project root. Null until set (Web users must set manually). */
  projectPath: string | null;
  /** Set when the open project's root says `extends: <name>` (patch mode). */
  extendsBase?: string;

  // Existing methods
  openProject: (source: ProjectSource) => Promise<void>;
  /**
   * Whether a write to `fs` may go ahead now; the session's gate asks this on every write. The open project's
   * files answer with the session's current source (`session.canEdit()`). Files this session opened that aren't
   * the open project's, because their open hasn't finished or another project replaced them, answer with the
   * source they were opened with. Any other file system answers as the open project does.
   */
  mayWrite: (fs: FileSystem) => boolean;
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

  save: () => Promise<void>;
  isDirty: () => boolean;
  /** Reload path keeps its signature; `openProject` passes `source` so it lands in the same `set` as `fs`. */
  loadProject: (fs: FileSystem, source?: ProjectSource) => Promise<void>;
  /**
   * Back to the start screen with no project: the session's project fields reset, as before a first open.
   * Nothing is written to disk, so there's nothing to clean up. The page's choices (recents) are not the session's.
   */
  closeProject: () => void;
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
function loadOwnTypes(session: Session, fs: FileSystem): Promise<void> {
  let published!: () => void;
  const shown = new Promise<void>((resolve) => (published = resolve));
  const load = session.types.getState().initialize(fs, published);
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

export function createFileStore(session: Session): StoreApi<FileStoreState> {
  /** Each write gate this session built, and the source its files were last opened with. */
  const openedWith = new WeakMap<FileSystem, ProjectSource>();
  const isGate = (fs: FileSystem | null): fs is GatedFileSystem => fs !== null && openedWith.has(fs);

  return createStore<FileStoreState>()((set, get) => ({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
    errorsCleared: 0,
    errorsRaised: 0,
    source: null,
    fs: null,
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
      set({ project: { root, canvases, byFile, errors: [] }, status: 'loaded', dirtyCanvases: new Set(), error: null, errorsCleared: get().errorsCleared + 1, extendsBase: undefined });
    },

    openProject: async (picked) => {
      // The session reads and writes the source's files through one gate, built here once. Opening the open
      // project's files again keeps its gate, so the identity checks see a reload of the same project.
      const files = isGate(picked.fs) ? picked.fs.inner : picked.fs;
      const held = get().fs;
      const fs: FileSystem = isGate(held) && held.inner === files ? held : gatedFileSystem(files, () => get().mayWrite(fs));
      const source: ProjectSource = { ...picked, fs };
      openedWith.set(fs, source);
      session.placement.getState().reset();
      session.base.getState().reset();
      set({ status: 'loading', error: null, errorsCleared: get().errorsCleared + 1 });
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
          if (await isProjectFolderItself(fs)) set({ status: 'error', error: PROJECT_FOLDER_PICKED_TEXT, errorsRaised: get().errorsRaised + 1 });
          else if (source.capabilities.write) set({ source, fs, status: 'needs_onboarding', error: null, errorsCleared: get().errorsCleared + 1 });
          else set({ status: 'error', error: NO_PROJECT_TEXT, errorsRaised: get().errorsRaised + 1 });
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
          set({ status: 'error', error: NOT_A_PROJECT_TEXT, errorsRaised: get().errorsRaised + 1 });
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
          errorsRaised: get().errorsRaised + 1,
        });
      }
    },

    mayWrite: (fs) => {
      const opened = fs === get().fs ? undefined : openedWith.get(fs);
      return opened ? opened.capabilities.write : session.canEdit().ok;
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
      set({ error: null, errorsCleared: get().errorsCleared + 1 }); // a save that succeeds clears the last one's failure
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
        set({ error: `Failed to save: ${summary}`, errorsRaised: get().errorsRaised + 1 });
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
        if (!typesLoaded) await Promise.all([loadOwnTypes(session, fs), nodeFonts]);
        set({ project, ...(source ? { source } : {}), fs, status: 'loaded', dirtyCanvases: new Set(), extendsBase: project.extends, error: null, errorsCleared: get().errorsCleared + 1 });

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
          errorsRaised: get().errorsRaised + 1,
        });
      }
    },

    closeProject: () => {
      // Back to the start screen (App renders ProjectGate whenever fs === null). No disk cleanup: a folder
      // abandoned at onboarding was only bound in memory, and `archcanvas` is created lazily by completeOnboarding.
      set({
        source: null,
        fs: null,
        status: 'idle',
        projectPath: null,
        error: null,
        errorsCleared: get().errorsCleared + 1,
        project: null,
        extendsBase: undefined,
        dirtyCanvases: new Set(),
      });
    },
  }));
}

export const useFileStore = sessionStore('file');

exposeStore(useFileStore);
