import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { dropWaiting, finishCanvasChange, goToCanvas, startCanvasChange } from '@/lib/canvasChange';
import { revealNode } from '@/lib/revealNode';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Session } from '@/session';
import { createTestSession, openInSession } from '../../helpers/session';

const project = {
  'archcanvas/main.yaml': {
    apiVersion: 'archcanvas/v1',
    project: { name: 'Test' },
    nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }, { id: 'x', type: 'data/database' }],
  },
  'archcanvas/a.yaml': { id: 'a', type: 'compute/service', nodes: [{ id: 'y', type: 'data/database' }] },
  'archcanvas/b.yaml': { id: 'b', type: 'compute/service', nodes: [{ id: 'z', type: 'data/database' }] },
};

/** The view on screen when a move leaves the canvas shown. */
const SHOWN = { x: 5, y: 6, zoom: 0.8 };

let session: Session;
const nav = () => session.navigation.getState();

beforeEach(async () => {
  vi.useFakeTimers();
  session = createTestSession();
  await openInSession(session, project);
  session.view.reactFlow = { fitView: vi.fn(), getNode: vi.fn((id: string) => ({ id })), getViewport: () => SHOWN } as never;
  // The root is on screen and its arrival fit has run, as the canvas leaves it.
  session.view.framedCanvasId = ROOT_CANVAS_KEY;
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

/** A navigation that has taken the lock and is still zooming away, as a dive does before it switches. */
function diveLeaving(): { switched: () => void } {
  expect(startCanvasChange(session, () => SHOWN)).toBe(true);
  return { switched: () => finishCanvasChange(session, 0) };
}

describe('goToCanvas: a plain move from a link or a list', () => {
  it('moves to another canvas, saving the view it leaves, and holds the lock as a dive does', () => {
    goToCanvas(session, 'a');
    expect(nav().currentCanvasId).toBe('a');
    expect(nav().savedViewports[ROOT_CANVAS_KEY]).toEqual(SHOWN);
    // A dive in its wake is ignored.
    expect(startCanvasChange(session, () => SHOWN)).toBe(false);
  });

  it('on the canvas the navigation names, makes its move at once, with no view saved and no lock taken', () => {
    const go = vi.fn();
    goToCanvas(session, ROOT_CANVAS_KEY, go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(nav().savedViewports).toEqual({});
    expect(startCanvasChange(session, () => SHOWN)).toBe(true);
  });

  it('waits while a change holds the lock, then moves', () => {
    const dive = diveLeaving();
    goToCanvas(session, 'a');
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);

    dive.switched();
    vi.advanceTimersByTime(0);
    expect(nav().currentCanvasId).toBe('a');
  });

  it('given after a reveal that waits, replaces it: the later move is the one made', () => {
    const dive = diveLeaving();
    revealNode(session, 'b', 'z');
    goToCanvas(session, 'a');

    dive.switched();
    vi.advanceTimersByTime(0);
    expect(nav().currentCanvasId).toBe('a');
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.view.focus).toBeNull();
  });

  it('waiting, is dropped when new files take its canvas away, file and ref both: it would open a canvas no longer there', () => {
    const dive = diveLeaving();
    goToCanvas(session, 'a');
    dropFromProject('a', { ref: true });

    dive.switched();
    vi.advanceTimersByTime(0);
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });

  it("waiting, still goes to a canvas only a ref names, whose file can't be loaded, as the status bar's link means to", () => {
    dropFromProject('a', { ref: false });
    const dive = diveLeaving();
    goToCanvas(session, 'a');

    dive.switched();
    vi.advanceTimersByTime(0);
    expect(nav().currentCanvasId).toBe('a');
  });
});

/** The project as new files would leave it without `canvasId`'s file, and with `ref`, without the root's ref to it too. */
function dropFromProject(canvasId: string, { ref }: { ref: boolean }): void {
  const p = session.file.getState().project!;
  const canvases = new Map(p.canvases);
  canvases.delete(canvasId);
  if (ref) {
    const root = canvases.get(ROOT_CANVAS_KEY)!;
    const nodes = (root.data.nodes ?? []).filter((n) => n.id !== canvasId);
    canvases.set(ROOT_CANVAS_KEY, { ...root, data: { ...root.data, nodes } });
  }
  session.file.setState({ project: { ...p, canvases } });
}

describe('dropWaiting', () => {
  it('drops the move or reveal waiting for the lock: nothing runs when it is released', () => {
    const dive = diveLeaving();
    revealNode(session, 'b', 'z');
    dropWaiting(session);

    dive.switched();
    vi.advanceTimersByTime(0);
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
  });
});
