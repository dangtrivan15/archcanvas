import { describe, it, expect, afterEach, vi } from 'vitest';
import type { Patch } from 'immer';
import { createSession, type Session } from '@/session';
import { useFileStore } from '@/store/fileStore';

const patch: Patch[] = [{ op: 'replace', path: ['x'], value: 1 }];
const inverse: Patch[] = [{ op: 'replace', path: ['x'], value: 0 }];

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
});

describe('history store', () => {
  it('undo history is per session', () => {
    const a = make();
    const b = make();

    a.history.getState().pushPatches('c', patch, inverse);

    expect(a.history.getState().canUndo).toBe(true);
    expect(b.history.getState().canUndo).toBe(false);
    expect(b.history.getState().undoStack).toHaveLength(0);
  });

  it('batches are per session', () => {
    const a = make();
    const b = make();

    a.history.getState().beginBatch();
    b.history.getState().pushPatches('c', patch, inverse);
    a.history.getState().commitBatch();

    // b's push was not swallowed by a's open batch
    expect(b.history.getState().undoStack).toHaveLength(1);
    expect(a.history.getState().undoStack).toHaveLength(0);
  });

  it('save points and canvas versions are per session', () => {
    const a = make();
    const b = make();
    const original = useFileStore.getState();
    const markClean = vi.fn();
    useFileStore.setState({
      markClean,
      getCanvas: () => ({ data: { nodes: [] } }) as never,
      updateCanvasData: () => {},
    });
    try {
      // Both push one edit to the same canvas id; only a records a save point after it.
      a.history.getState().pushPatches('c', patch, inverse);
      a.history.getState().markSavePoint('c');
      b.history.getState().pushPatches('c', patch, inverse);

      // Undoing in a goes back below its save point: dirty. Undoing in b goes back to its
      // (default) save point: clean. A shared version map would answer the same for both.
      a.history.getState().undo();
      expect(markClean).not.toHaveBeenCalled();
      b.history.getState().undo();
      expect(markClean).toHaveBeenCalledWith('c');
    } finally {
      useFileStore.setState({
        markClean: original.markClean,
        getCanvas: original.getCanvas,
        updateCanvasData: original.updateCanvasData,
      });
    }
  });
});

describe('navigation store', () => {
  it('navigation is per session', () => {
    const a = make();
    const b = make();

    a.navigation.getState().navigateTo('sub');

    expect(a.navigation.getState().currentCanvasId).toBe('sub');
    expect(b.navigation.getState().currentCanvasId).toBe('__root__');
  });

  it('leaving a canvas clears its own session history and selection only', () => {
    const a = make();
    const b = make();
    a.history.getState().pushPatches('c', patch, inverse);
    b.history.getState().pushPatches('c', patch, inverse);
    a.canvas.getState().selectNodes(['n']);
    b.canvas.getState().selectNodes(['n']);

    a.navigation.getState().navigateTo('sub');

    expect(a.history.getState().canUndo).toBe(false);
    expect(a.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(b.history.getState().canUndo).toBe(true);
    expect(b.canvas.getState().selectedNodeIds.size).toBe(1);
  });
});

describe('canvas store', () => {
  it('selection is per session', () => {
    const a = make();
    const b = make();

    a.canvas.getState().selectNodes(['x']);

    expect([...a.canvas.getState().selectedNodeIds]).toEqual(['x']);
    expect(b.canvas.getState().selectedNodeIds.size).toBe(0);
  });

  it('the project-writes watch is per session and ends with dispose', () => {
    const a = make();
    const b = make();
    const project = () => useFileStore.getState().project;

    a.canvas.getState().setWriteError('refused');
    b.canvas.getState().setWriteError('refused too');
    useFileStore.setState({ project: { ...project() } as never });
    expect(a.canvas.getState().writeError).toBeNull();
    expect(b.canvas.getState().writeError).toBeNull();

    // One watch per session: a second error on a does not stack a second subscription.
    a.canvas.getState().setWriteError('again');
    b.canvas.getState().setWriteError('again');
    a.dispose();
    useFileStore.setState({ project: { ...project() } as never });
    expect(a.canvas.getState().writeError).toBe('again');
    expect(b.canvas.getState().writeError).toBeNull();
  });
});
