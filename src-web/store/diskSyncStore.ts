import { create } from 'zustand';
import { produceWithPatches } from 'immer';
import { Canvas, PatchCanvas } from '../types';
import { ROOT_CANVAS_KEY, type LoadIssue, type LoadedCanvas } from '../storage/fileResolver';
import { ParseError, parseCanvas, type ParsedCanvas } from '../storage/yamlCodec';
import { contentHash } from '../storage/contentHash';
import { firstLine, reasonOf } from '../storage/errorText';
import type { DiskChange } from '../storage/diskWatcher';
import { useFileStore } from './fileStore';
import { useHistoryStore } from './historyStore';
import { useDiffStore } from './diffStore';

/** A disk version the app has not taken, because taking it would drop unsaved edits. */
export interface DiskConflict {
  canvasId: string;
  filePath: string;
  kind: 'changed' | 'deleted';
  /** `watch`: found by polling. `save`: found when a save was about to overwrite it. */
  origin: 'watch' | 'save';
  /** The version on disk; null when the file is gone. */
  disk: { content: string; hash: string } | null;
  /** Set when the change also alters which files the project loads. */
  fullReload?: boolean;
}

interface DiskSyncState {
  conflicts: Map<string, DiskConflict>;
  /** Canvases whose file on disk cannot be loaded; the app keeps the last good data and refuses edits. */
  readOnly: Map<string, LoadIssue>;

  /** Path -> hash of the version the app holds, for every canvas that has a file. */
  watchedPaths(): Map<string, string | undefined>;
  /** Idempotent: applying the same change again changes nothing. */
  applyBatch(changes: DiskChange[]): Promise<void>;
  /** Keep the app's version; the disk version is acknowledged and the next save overwrites it. */
  keepMine(canvasId: string): void;
  /** Take the disk version of a conflicted canvas as one undoable step. */
  loadFromDisk(canvasId: string): Promise<void>;
  /** Take the app's version over the disk's: acknowledge the disk, then save. */
  overwrite(canvasId: string): Promise<void>;
  /** Record that a save found the disk version differs from the one the app holds. */
  raise(canvasId: string, filePath: string, disk: { content: string; hash: string } | null): void;
  /** Show the diff between the disk version and the current canvases. */
  compare(canvasId: string): void;
  reset(): void;
}

function parseOnDisk(content: string): ParsedCanvas {
  const project = useFileStore.getState().project;
  return project?.extends
    ? (parseCanvas(content, PatchCanvas) as unknown as ParsedCanvas)
    : parseCanvas(content, Canvas);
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
function canvasAt(path: string): [string, LoadedCanvas] | undefined {
  const project = useFileStore.getState().project;
  if (!project) return undefined;
  for (const entry of project.canvases) {
    if (entry[1].filePath === path) return entry;
  }
  return undefined;
}

/** The canvas file that names `path` through a ref node. */
function referrerFile(path: string): string {
  const project = useFileStore.getState().project;
  for (const canvas of project?.canvases.values() ?? []) {
    for (const node of canvas.data.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string' && `.archcanvas/${node.ref}` === path) {
        return canvas.filePath;
      }
    }
  }
  return project?.root.filePath ?? path;
}

/** Replace the canvas with the parsed disk version as one undoable step, leaving it clean. */
function reload(canvasId: string, parsed: ParsedCanvas, hash: string): void {
  const file = useFileStore.getState();
  const old = file.getCanvas(canvasId);
  if (!old) return;
  const [next, patches, inverse] = produceWithPatches(old.data, () => parsed.data);
  file.replaceFromDisk(canvasId, next, parsed.doc, hash);
  // A text-only change (comments, formatting) leaves the data equal: nothing to undo.
  if (JSON.stringify(old.data) !== JSON.stringify(next)) {
    useHistoryStore.getState().pushPatches(canvasId, patches, inverse);
  }
  useHistoryStore.getState().markSavePoint(canvasId);
}

export const useDiskSyncStore = create<DiskSyncState>((set, get) => {
  const clear = (canvasId: string) =>
    set((s) => ({ conflicts: without(s.conflicts, canvasId), readOnly: without(s.readOnly, canvasId) }));
  const setConflict = (conflict: DiskConflict) =>
    set((s) => ({
      conflicts: new Map(s.conflicts).set(conflict.canvasId, conflict),
      readOnly: without(s.readOnly, conflict.canvasId),
    }));
  const setReadOnly = (canvasId: string, issue: LoadIssue) =>
    set((s) => ({
      readOnly: new Map(s.readOnly).set(canvasId, issue),
      conflicts: without(s.conflicts, canvasId),
    }));

  function applyOne(change: DiskChange): void {
    const found = canvasAt(change.path);
    if (!found) return;
    const [canvasId, canvas] = found;
    const file = useFileStore.getState();

    if (change.content === null) {
      if (canvas.diskHash === undefined) {
        clear(canvasId);
        return;
      }
      if (canvasId === ROOT_CANVAS_KEY) {
        setReadOnly(canvasId, {
          code: 'ref-load-failed',
          severity: 'error',
          file: change.path,
          message: `${change.path} was deleted`,
        });
        return;
      }
      if (file.dirtyCanvases.has(canvasId)) {
        setConflict({ canvasId, filePath: change.path, kind: 'deleted', origin: 'watch', disk: null });
        return;
      }
      clear(canvasId);
      file.unloadCanvas(canvasId, deletedIssue(change.path));
      return;
    }

    const hash = contentHash(change.content);
    if (hash === canvas.diskHash) {
      clear(canvasId);
      return;
    }

    let parsed: ParsedCanvas;
    try {
      parsed = parseOnDisk(change.content);
    } catch (err) {
      setReadOnly(canvasId, unreadable(change.path, err));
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
    reload(canvasId, parsed, hash);
  }

  function deletedIssue(path: string): LoadIssue {
    return {
      code: 'ref-load-failed',
      severity: 'error',
      file: referrerFile(path),
      message: `Failed to load ref '${path.replace(/^\.archcanvas\//, '')}': not found`,
    };
  }

  return {
    conflicts: new Map(),
    readOnly: new Map(),

    watchedPaths() {
      const out = new Map<string, string | undefined>();
      const project = useFileStore.getState().project;
      for (const canvas of project?.canvases.values() ?? []) {
        if (canvas.filePath === '') continue;
        out.set(canvas.filePath, canvas.diskHash);
      }
      return out;
    },

    async applyBatch(changes) {
      for (const change of changes) applyOne(change);
    },

    keepMine(canvasId) {
      const conflict = get().conflicts.get(canvasId);
      if (!conflict) return;
      useFileStore.getState().setDiskHash(canvasId, conflict.disk?.hash);
      clear(canvasId);
    },

    async overwrite(canvasId) {
      const fs = useFileStore.getState().fs;
      if (!fs || !get().conflicts.has(canvasId)) return;
      get().keepMine(canvasId);
      await useFileStore.getState().saveCanvas(fs, canvasId);
    },

    raise(canvasId, filePath, disk) {
      setConflict({ canvasId, filePath, kind: disk === null ? 'deleted' : 'changed', origin: 'save', disk });
    },

    async loadFromDisk(canvasId) {
      const conflict = get().conflicts.get(canvasId);
      if (!conflict) return;
      if (conflict.disk === null) {
        clear(canvasId);
        useFileStore.getState().unloadCanvas(canvasId, deletedIssue(conflict.filePath));
        return;
      }
      let parsed: ParsedCanvas;
      try {
        parsed = parseOnDisk(conflict.disk.content);
      } catch (err) {
        setReadOnly(canvasId, unreadable(conflict.filePath, err));
        return;
      }
      clear(canvasId);
      reload(canvasId, parsed, conflict.disk.hash);
    },

    compare(canvasId) {
      const conflict = get().conflicts.get(canvasId);
      const project = useFileStore.getState().project;
      if (!conflict || !project) return;
      const base = new Map<string, Canvas>();
      for (const [id, loaded] of project.canvases) base.set(id, loaded.data);
      if (conflict.disk === null) {
        base.delete(canvasId);
      } else {
        try {
          base.set(canvasId, parseOnDisk(conflict.disk.content).data as Canvas);
        } catch {
          return;
        }
      }
      useDiffStore.getState().computeFromCanvases(base, 'disk');
    },

    reset() {
      set({ conflicts: new Map(), readOnly: new Map() });
    },
  };
});
