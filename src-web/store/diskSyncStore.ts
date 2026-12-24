import { createStore, type StoreApi } from 'zustand';
import { produceWithPatches } from 'immer';
import { Canvas, PatchCanvas } from '../types';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY, type LoadIssue, type LoadedCanvas } from '../storage/fileResolver';
import { ParseError, parseCanvas, type ParsedCanvas } from '../storage/yamlCodec';
import { contentHash } from '../storage/contentHash';
import { PROJECT_API_VERSION, isProjectManifest } from '../core/projectFolder';
import type { FileSystem } from '../platform/fileSystem';
import { firstLine, reasonOf } from '../storage/errorText';
import type { DiskChange } from '../storage/diskWatcher';
import { neverWrittenReachableFrom } from './fileStore';
import {
  ancestorsOf,
  commitStaged,
  isAboutFile,
  refNodes,
  refPath,
  referrerOf,
  settleIssues,
  stageRefs,
  unresolvedRefPaths,
  type MissingRef,
} from './diskSyncRefs';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

const RETRY_MS = 3000;

/** A disk version the app has not taken, because taking it would drop unsaved edits. */
export interface DiskConflict {
  canvasId: string;
  filePath: string;
  kind: 'changed' | 'deleted' | 'unlinked';
  /** `watch`: found by polling. `save`: found when a save was about to overwrite it. */
  origin: 'watch' | 'save';
  /** `unlinked`: the parent no longer refs this subsystem, which has unsaved edits. */
  /** The version on disk; null when the file is gone. */
  disk: { content: string; hash: string } | null;
  /** Set when the change also alters which files the project loads. */
  fullReload?: boolean;
}

export interface DiskSyncState {
  conflicts: Map<string, DiskConflict>;
  /** Canvases whose file on disk cannot be loaded; the app keeps the last good data and refuses edits. */
  readOnly: Map<string, LoadIssue>;

  /** Path -> hash of the version the app holds, for every canvas that has a file. */
  watchedPaths(): Map<string, string | undefined>;
  /**
   * Idempotent: applying the same change again changes nothing. `fs` is the filesystem the
   * changes were read from; a batch from any other than the open project's applies nothing.
   */
  applyBatch(changes: DiskChange[], fs?: FileSystem): Promise<void>;
  /**
   * Keep the app's version; the disk version is acknowledged and the next save overwrites it.
   * The canvas has unsaved changes afterwards, whatever its history: it differs from the disk.
   */
  keepMine(canvasId: string): void;
  /** Take the disk version of a conflicted canvas as one undoable step. */
  loadFromDisk(canvasId: string): Promise<void>;
  /** Load the refs that were still missing a poll ago; report those that are still missing. */
  retryPending(): Promise<void>;
  /** Take the app's version over the disk's: acknowledge the disk, then save. */
  overwrite(canvasId: string): Promise<void>;
  /**
   * Record that a save found the disk version differs from the one the app holds. A disk
   * version that doesn't parse makes the canvas read-only instead of raising a conflict.
   */
  raise(canvasId: string, filePath: string, disk: { content: string; hash: string } | null): 'conflict' | 'read-only';
  /** Show the diff between the disk version and the current canvases. */
  compare(canvasId: string): void;
  reset(): void;
}

function parseOnDisk(session: Session, content: string): ParsedCanvas {
  const project = session.file.getState().project;
  return project?.extends
    ? (parseCanvas(content, PatchCanvas) as unknown as ParsedCanvas)
    : parseCanvas(content, Canvas);
}

/**
 * A root without the identity line: an edit dropped it, or another tool's file took main.yaml's place. It is
 * never loaded, and never saved over, which would leave a file the CLI and the next open don't take for a project.
 */
function unmarkedRoot(content: string): LoadIssue | undefined {
  if (isProjectManifest(content)) return undefined;
  return {
    code: 'file-invalid',
    severity: 'error',
    file: MAIN_CANVAS_FILE,
    message: `it has no "apiVersion: ${PROJECT_API_VERSION}" line`,
  };
}

function unreadable(filePath: string, err: unknown): LoadIssue {
  return {
    code: err instanceof ParseError ? err.code : 'file-unparseable',
    severity: 'error',
    file: filePath,
    message: err instanceof ParseError ? firstLine(err.message) : reasonOf(err),
  };
}

function without<K, V>(map: Map<K, V>, key: K): Map<K, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

/** The loaded canvas whose file is `path`. */
function canvasAt(session: Session, path: string): [string, LoadedCanvas] | undefined {
  const project = session.file.getState().project;
  if (!project) return undefined;
  for (const entry of project.canvases) {
    if (entry[1].filePath === path) return entry;
  }
  return undefined;
}

/** Two values hold the same data, whatever the key order. */
function sameData(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, norm(x)]))
        : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/**
 * Replace the canvas with the parsed disk version, leaving it clean. On screen, this is one
 * undoable step. Off screen, it records none and drops the canvas's older entries: the undo
 * stack is shared by every canvas, so Undo would revert a canvas the user cannot see.
 */
function reload(session: Session, canvasId: string, parsed: ParsedCanvas, hash: string): void {
  const file = session.file.getState();
  const old = file.getCanvas(canvasId);
  if (!old) return;
  const [next, patches, inverse] = produceWithPatches(old.data, () => parsed.data);
  file.replaceFromDisk(canvasId, next, hash);
  const history = session.history.getState();
  if (canvasId !== session.navigation.getState().currentCanvasId) {
    history.forgetCanvas(canvasId);
    return;
  }
  // A text-only change (comments, formatting) leaves the data equal: nothing to undo.
  if (JSON.stringify(old.data) !== JSON.stringify(next)) {
    history.pushPatches(canvasId, patches, inverse);
  }
  history.markSavePoint(canvasId);
}

export function createDiskSyncStore(session: Session): StoreApi<DiskSyncState> {
  return createStore<DiskSyncState>()((set, get) => {
    /** Refs added this session whose file was not there yet; one retry decides. */
    const pending = new Map<string, MissingRef>();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const clearRetry = () => {
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      retryTimer = undefined;
    };
    session.own(clearRetry);

    /**
     * Compare shows one conflict's disk version over the canvases. Once a conflict ends or its
     * disk version is replaced, that overlay is stale; its ghost nodes would share ids with real ones.
     */
    const endDiskCompare = () => {
      const diff = session.diff.getState();
      if (diff.baseRef === 'disk') diff.disable();
    };

    const clear = (canvasId: string) => {
      const ended = get().conflicts.has(canvasId);
      set((s) => ({ conflicts: without(s.conflicts, canvasId), readOnly: without(s.readOnly, canvasId) }));
      if (ended) endDiskCompare();
    };
    const setConflict = (conflict: DiskConflict) => {
      const replaced = get().conflicts.get(conflict.canvasId);
      set((s) => ({
        conflicts: new Map(s.conflicts).set(conflict.canvasId, conflict),
        readOnly: without(s.readOnly, conflict.canvasId),
      }));
      if (replaced && replaced.disk?.hash !== conflict.disk?.hash) endDiskCompare();
    };
    const setReadOnly = (canvasId: string, issue: LoadIssue) => {
      const ended = get().conflicts.has(canvasId);
      set((s) => ({
        readOnly: new Map(s.readOnly).set(canvasId, issue),
        conflicts: without(s.conflicts, canvasId),
      }));
      if (ended) endDiskCompare();
    };

    const schemaNow = () => (session.file.getState().project?.extends ? PatchCanvas : Canvas);
    const sameProject = (fs: FileSystem) => session.file.getState().fs === fs;

    function scheduleRetry(): void {
      if (session.disposed || pending.size === 0 || retryTimer !== undefined) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        get().retryPending().catch((err) => console.error('[diskSync] retry failed', err));
      }, RETRY_MS);
    }

    async function readDisk(fs: FileSystem, path: string): Promise<{ content: string; hash: string } | null> {
      try {
        if (!(await fs.exists(path))) return null;
        const content = await fs.readFile(path);
        return { content, hash: contentHash(content) };
      } catch {
        return null;
      }
    }

    /**
     * The ref nodes naming `paths` were removed by a disk change. Unload each file's canvas when no
     * loaded canvas names it any more, then do the same for what it referenced. A canvas with
     * unsaved edits stays and is flagged instead.
     */
    async function dropUnreferenced(fs: FileSystem, paths: string[]): Promise<void> {
      for (const path of paths) {
        const found = canvasAt(session, path);
        if (!found || referrerOf(session, path)) continue;
        const [id, canvas] = found;
        const file = session.file.getState();
        if (file.dirtyCanvases.has(id)) {
          // Never written to disk: the app's own creation, not something a ref dropped.
          if (canvas.diskHash === undefined || get().conflicts.get(id)?.kind === 'deleted') continue;
          const disk = await readDisk(fs, path);
          if (!sameProject(fs)) return;
          setConflict({ canvasId: id, filePath: path, kind: disk ? 'unlinked' : 'deleted', origin: 'watch', disk });
          continue;
        }
        const children = refNodes(canvas).map((n) => refPath(n.ref));
        clear(id);
        file.unloadCanvas(id);
        await dropUnreferenced(fs, children);
      }
    }

    /** Bring the loaded canvases in line with the refs of `canvasId`'s current version. */
    async function syncStructure(fs: FileSystem, canvasId: string, before: string[]): Promise<void> {
      const project = session.file.getState().project;
      const canvas = project?.canvases.get(canvasId);
      if (!project || !canvas) return;
      const after = new Set(refNodes(canvas).map((n) => refPath(n.ref)));
      await dropUnreferenced(fs, before.filter((p) => !after.has(p)));
      if (!sameProject(fs)) return;
      const nodes = refNodes(canvas).filter((n) => !project.byFile.has(refPath(n.ref)));
      if (nodes.length === 0) return;
      const staged = await stageRefs(session, fs, schemaNow(), canvas, nodes, ancestorsOf(session, canvas.filePath));
      if (!sameProject(fs)) return;
      for (const m of staged.missing) pending.set(m.path, m);
      commitStaged(session, staged);
    }

    /** A ref that was unresolved (missing or broken) now has a file on disk. */
    async function loadUnresolved(fs: FileSystem, path: string): Promise<void> {
      const holder = referrerOf(session, path);
      if (!holder || !unresolvedRefPaths(session).has(path)) return;
      const staged = await stageRefs(session, fs, schemaNow(), holder.canvas, [holder.node], ancestorsOf(session, holder.canvas.filePath));
      if (!sameProject(fs)) return;
      // The file itself failed: replace its issue. Files below it get the one-retry rule.
      for (const m of staged.missing) {
        if (m.path === path) staged.issues.push(m.issue);
        else pending.set(m.path, m);
      }
      pending.delete(path);
      commitStaged(session, staged);
    }

    /** An `extends` or `projects` change alters which files the project is made of. */
    async function fullReloadNeeded(fs: FileSystem, change: DiskChange & { content: string }): Promise<boolean> {
      const project = session.file.getState().project;
      if (!project) return false;
      let lenient;
      try {
        lenient = parseCanvas(change.content, PatchCanvas).data;
      } catch {
        return false;
      }
      const root = project.root.data as { projects?: unknown };
      if (lenient.extends === project.extends && sameData(lenient.projects, root.projects)) return false;

      const invalid = rootIssue(change.content);
      if (invalid) {
        setReadOnly(ROOT_CANVAS_KEY, invalid);
        return true;
      }
      if (session.file.getState().dirtyCanvases.size > 0) {
        setConflict({
          canvasId: ROOT_CANVAS_KEY,
          filePath: change.path,
          kind: 'changed',
          origin: 'watch',
          disk: { content: change.content, hash: contentHash(change.content) },
          fullReload: true,
        });
      } else {
        await reloadProject(fs, change.content);
      }
      return true;
    }

    /** Why `content` can't be the root, read with the schema it implies (`extends` -> patch). */
    function rootIssue(content: string): LoadIssue | undefined {
      try {
        if (!parseCanvas(content, PatchCanvas).data.extends) parseCanvas(content, Canvas);
      } catch (err) {
        return unreadable(MAIN_CANVAS_FILE, err);
      }
      return unmarkedRoot(content);
    }

    /** Reload the project through the open path; a root that can't load makes it read-only instead. */
    async function reloadProject(fs: FileSystem, content: string): Promise<void> {
      const invalid = rootIssue(content);
      if (invalid) {
        setReadOnly(ROOT_CANVAS_KEY, invalid);
        return;
      }
      await session.file.getState().loadProject(fs);
      session.history.getState().clear();
      get().reset();
    }

    /** The file of an unresolved ref is gone: whatever was wrong with it, it is now missing. */
    function unresolvedGone(path: string): void {
      const issue = deletedIssue(path);
      if (!issue || !unresolvedRefPaths(session).has(path)) return;
      session.file.getState().updateErrors((errors) => [...errors.filter((e) => !isAboutFile(e, path)), issue]);
    }

    async function applyOne(change: DiskChange, fs: FileSystem): Promise<void> {
      const found = canvasAt(session, change.path);
      if (!found) {
        if (change.content !== null) await loadUnresolved(fs, change.path);
        else unresolvedGone(change.path);
        return;
      }
      const [canvasId, canvas] = found;
      const file = session.file.getState();

      if (change.content === null) {
        if (canvas.diskHash === undefined) {
          clear(canvasId);
          return;
        }
        if (file.dirtyCanvases.has(canvasId)) {
          setConflict({ canvasId, filePath: change.path, kind: 'deleted', origin: 'watch', disk: null });
          return;
        }
        // The project can't exist without its root, so a clean one is kept, read-only.
        if (canvasId === ROOT_CANVAS_KEY) {
          setReadOnly(canvasId, {
            code: 'ref-load-failed',
            severity: 'error',
            file: change.path,
            message: `${change.path} was deleted`,
            target: change.path,
          });
          return;
        }
        clear(canvasId);
        const children = refNodes(canvas).map((n) => refPath(n.ref));
        file.unloadCanvas(canvasId, deletedIssue(change.path));
        await dropUnreferenced(fs, children);
        return;
      }

      const hash = contentHash(change.content);
      if (hash === canvas.diskHash) {
        clear(canvasId);
        // A batch redelivered after a failure may have stopped before its structure step.
        await syncStructure(fs, canvasId, []);
        return;
      }

      if (change.path === MAIN_CANVAS_FILE && (await fullReloadNeeded(fs, change as DiskChange & { content: string }))) {
        return;
      }

      let parsed: ParsedCanvas;
      try {
        parsed = parseOnDisk(session, change.content);
      } catch (err) {
        setReadOnly(canvasId, unreadable(change.path, err));
        return;
      }
      const unmarked = canvasId === ROOT_CANVAS_KEY ? unmarkedRoot(change.content) : undefined;
      if (unmarked) {
        setReadOnly(canvasId, unmarked);
        return;
      }

      if (file.dirtyCanvases.has(canvasId)) {
        setConflict({
          canvasId,
          filePath: change.path,
          kind: 'changed',
          origin: 'watch',
          disk: { content: change.content, hash },
        });
        return;
      }
      clear(canvasId);
      const before = refNodes(canvas).map((n) => refPath(n.ref));
      reload(session, canvasId, parsed, hash);
      await syncStructure(fs, canvasId, before);
    }

    /** The issue for a subsystem file that is gone, or none when no ref names it any more. */
    function deletedIssue(path: string): LoadIssue | undefined {
      const holder = referrerOf(session, path);
      if (!holder) return undefined;
      return {
        code: 'ref-load-failed',
        severity: 'error',
        file: holder.canvas.filePath,
        message: `Failed to load ref '${holder.node.ref}': not found`,
        target: path,
      };
    }

    return {
      conflicts: new Map(),
      readOnly: new Map(),

      watchedPaths() {
        const out = new Map<string, string | undefined>();
        const project = session.file.getState().project;
        for (const canvas of project?.canvases.values() ?? []) {
          if (canvas.filePath === '') continue;
          out.set(canvas.filePath, canvas.diskHash);
        }
        for (const path of unresolvedRefPaths(session)) {
          if (!out.has(path)) out.set(path, undefined);
        }
        return out;
      },

      async applyBatch(changes, from) {
        const fs = from ?? session.file.getState().fs;
        if (!fs || !sameProject(fs)) return;
        for (const change of changes) {
          if (!sameProject(fs)) return;
          await applyOne(change, fs);
        }
        if (!sameProject(fs)) return;
        settleIssues(session);
        scheduleRetry();
      },

      async retryPending() {
        clearRetry();
        const fs = session.file.getState().fs;
        if (!fs) return;
        for (const item of [...pending.values()]) {
          const holder = unresolvedRefPaths(session).has(item.path) ? referrerOf(session, item.path) : undefined;
          if (!holder) {
            pending.delete(item.path);
            continue;
          }
          const staged = await stageRefs(session, fs, schemaNow(), holder.canvas, [holder.node], ancestorsOf(session, holder.canvas.filePath));
          if (!sameProject(fs)) return;
          // Still missing now: report it. Nothing is retried a second time.
          for (const m of staged.missing) staged.issues.push(m.issue);
          pending.delete(item.path);
          commitStaged(session, staged);
        }
        settleIssues(session);
      },

      keepMine(canvasId) {
        const conflict = get().conflicts.get(canvasId);
        if (!conflict) return;
        const file = session.file.getState();
        file.setDiskHash(canvasId, conflict.disk?.hash);
        file.markDirty(canvasId);
        session.history.getState().dropSavePoint(canvasId);
        clear(canvasId);
      },

      async overwrite(canvasId) {
        const fs = session.file.getState().fs;
        if (!fs || !get().conflicts.has(canvasId)) return;
        get().keepMine(canvasId);
        await session.file.getState().saveCanvas(fs, canvasId);
        // A ref the saved canvas now names must not point at a file never written.
        for (const id of neverWrittenReachableFrom(session.file.getState().project, canvasId)) {
          await session.file.getState().saveCanvas(fs, id);
        }
      },

      raise(canvasId, filePath, disk) {
        if (disk !== null) {
          try {
            parseOnDisk(session, disk.content);
          } catch (err) {
            setReadOnly(canvasId, unreadable(filePath, err));
            return 'read-only';
          }
          const unmarked = canvasId === ROOT_CANVAS_KEY ? unmarkedRoot(disk.content) : undefined;
          if (unmarked) {
            setReadOnly(canvasId, unmarked);
            return 'read-only';
          }
        }
        setConflict({ canvasId, filePath, kind: disk === null ? 'deleted' : 'changed', origin: 'save', disk });
        return 'conflict';
      },

      async loadFromDisk(canvasId) {
        const conflict = get().conflicts.get(canvasId);
        if (!conflict) return;
        const fs = session.file.getState().fs;
        if (!fs) return;
        // There is no root on disk to load, and unloading the root would close the project.
        if (canvasId === ROOT_CANVAS_KEY && conflict.disk === null) return;
        if (conflict.fullReload && conflict.disk) {
          await reloadProject(fs, conflict.disk.content);
          return;
        }
        if (conflict.kind === 'unlinked' || conflict.disk === null) {
          const gone = session.file.getState().getCanvas(canvasId);
          const children = gone ? refNodes(gone).map((n) => refPath(n.ref)) : [];
          clear(canvasId);
          session.file
            .getState()
            .unloadCanvas(canvasId, conflict.kind === 'unlinked' ? undefined : deletedIssue(conflict.filePath));
          await dropUnreferenced(fs, children);
          if (sameProject(fs)) settleIssues(session);
          return;
        }
        let parsed: ParsedCanvas;
        try {
          parsed = parseOnDisk(session, conflict.disk.content);
        } catch (err) {
          setReadOnly(canvasId, unreadable(conflict.filePath, err));
          return;
        }
        clear(canvasId);
        const before = refNodes(session.file.getState().getCanvas(canvasId) ?? ({ data: {} } as LoadedCanvas)).map((n) => refPath(n.ref));
        reload(session, canvasId, parsed, conflict.disk.hash);
        await syncStructure(fs, canvasId, before);
        if (!sameProject(fs)) return;
        settleIssues(session);
        scheduleRetry();
      },

      compare(canvasId) {
        const conflict = get().conflicts.get(canvasId);
        const project = session.file.getState().project;
        if (!conflict || !project) return;
        const base = new Map<string, Canvas>();
        for (const [id, loaded] of project.canvases) base.set(id, loaded.data);
        if (conflict.disk === null) {
          base.delete(canvasId);
        } else {
          try {
            base.set(canvasId, parseOnDisk(session, conflict.disk.content).data as Canvas);
          } catch (err) {
            // A disk version that doesn't parse makes the canvas read-only, never a conflict.
            console.error('[diskSync] compare: the conflict\'s disk version does not parse', err);
            return;
          }
        }
        session.diff.getState().computeFromCanvases(base, 'disk');
      },

      reset() {
        pending.clear();
        clearRetry();
        const ended = get().conflicts.size > 0;
        set({ conflicts: new Map(), readOnly: new Map() });
        if (ended) endDiskCompare();
      },
    };
  });
}

export const useDiskSyncStore = sessionStore('diskSync');
