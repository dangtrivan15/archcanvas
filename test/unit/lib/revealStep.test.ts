import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { revealStep } from '@/lib/revealStep';
import { edgeRefKey } from '@/core/graph/engine';
import { selectionKeyOf } from '@/store/canvasStore';
import { useUiStore } from '@/store/uiStore';
import type { DiffStep } from '@/core/diff/steps';
import type { Edge } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Session } from '@/session';
import { createTestSession, openInSession } from '../../helpers/session';

const project = {
  'archcanvas/main.yaml': {
    apiVersion: 'archcanvas/v1',
    project: { name: 'Test' },
    nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'x', type: 'data/database' }],
  },
  'archcanvas/a.yaml': {
    id: 'a',
    type: 'compute/service',
    displayName: 'Alpha',
    nodes: [{ id: 'y', type: 'data/database' }, { id: 'z', type: 'data/database' }, { id: 'b', ref: 'b.yaml' }],
  },
  'archcanvas/b.yaml': { id: 'b', type: 'compute/service', nodes: [{ id: 'q', type: 'data/database' }] },
};

const edge: Edge = { from: { node: 'y' }, to: { node: 'z' } };
const nodeStep = (over: Partial<Extract<DiffStep, { kind: 'node' }>> = {}): DiffStep => ({
  kind: 'node', canvasId: 'a', path: ['a'], nodeId: 'y', status: 'modified', subsystem: false, properties: [], ...over,
});
const edgeStep = (over: Partial<Extract<DiffStep, { kind: 'edge' }>> = {}): DiffStep => ({
  kind: 'edge', canvasId: 'a', path: ['a'], edge, status: 'modified', properties: [], ...over,
});

let session: Session;
let fitView: ReturnType<typeof vi.fn>;
let getEdge: ReturnType<typeof vi.fn>;
const FIT = { duration: expect.any(Number), padding: 0.3 };
/** The view on screen when a step leaves the canvas shown. */
const SHOWN = { x: 5, y: 6, zoom: 0.8 };

/** Runs the fit the step left for its canvas's arrival, as the canvas does once that canvas is measured. */
function arrive(canvasId: string): void {
  const focus = session.view.focus;
  expect(focus?.canvasId).toBe(canvasId);
  // The walk's own: the walk starting over drops it (diffStore).
  expect(focus?.walk).toBe(true);
  focus!.fit();
}

/** The canvas element's size, as the fit reads it. */
function canvasOfSize(width: number, height: number): void {
  session.view.canvasElement = { offsetWidth: width, offsetHeight: height } as HTMLElement;
}

/** The canvas at the end of `path` is on screen and its arrival fit has run, as the canvas leaves it. */
function showing(path: string[]): void {
  session.navigation.getState().openPath(path);
  session.view.framedCanvasId = path.at(-1) ?? ROOT_CANVAS_KEY;
}

beforeEach(async () => {
  vi.useFakeTimers();
  session = createTestSession();
  await openInSession(session, project);
  fitView = vi.fn();
  getEdge = vi.fn((id: string) => (id === edgeRefKey(edge) || id === `diff-removed-${edgeRefKey(edge)}` ? { source: 'y', target: 'z' } : undefined));
  session.view.reactFlow = { fitView, getEdge, getViewport: () => SHOWN } as never;
  session.view.framedCanvasId = ROOT_CANVAS_KEY;
});
const initialUi = useUiStore.getState();
afterEach(() => {
  vi.useRealTimers();
  useUiStore.setState(initialUi, true);
});

describe('revealStep', () => {
  it("opens the path, selects a live node, clears walkFocus, and leaves the fit to the new canvas's arrival", () => {
    session.diff.getState().setWalkFocus({ canvasId: 'a', id: 'stale' });
    revealStep(session, nodeStep());

    expect(session.navigation.getState().breadcrumb.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'a']);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);
    expect(session.diff.getState().walkFocus).toBeNull();
    vi.runAllTimers();
    expect(fitView).not.toHaveBeenCalled();
    arrive('a');
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('fits at once when the canvas is already open', () => {
    showing(['a']);
    revealStep(session, nodeStep());
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('leaves its focus on the canvas shown for an arrival fit still to come there (a re-armed one), which frames it again', () => {
    showing(['a']);
    revealStep(session, nodeStep());
    arrive('a');
    expect(fitView).toHaveBeenCalledTimes(2);
    expect(fitView).toHaveBeenLastCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it("on the canvas shown before its arrival fit has run: fits nothing now, and leaves the step to that arrival", () => {
    showing(['a']);
    session.view.framedCanvasId = null;
    revealStep(session, nodeStep());
    vi.runAllTimers();
    expect(fitView).not.toHaveBeenCalled();
    arrive('a');
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('the latest step wins: a second step in the same tick, before the canvas arrives, replaces the focus its arrival frames and fits nothing now', () => {
    revealStep(session, nodeStep());
    revealStep(session, nodeStep({ nodeId: 'z' }));
    expect(fitView).not.toHaveBeenCalled();
    arrive('a');
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenLastCalledWith({ nodes: [{ id: 'z' }], ...FIT });
  });

  it('a step that leaves a canvas saves the view it had, so a return there restores it, as after a dive', () => {
    revealStep(session, nodeStep());
    expect(session.navigation.getState().savedViewports[ROOT_CANVAS_KEY]).toEqual(SHOWN);
  });

  it("a step on the canvas shown that only gives it its full breadcrumb is no canvas change: it saves nothing and holds nothing up", () => {
    // `b` shown from a reveal's short breadcrumb (root, b), which the step's full path replaces.
    session.navigation.getState().navigateTo('b');
    session.view.framedCanvasId = 'b';
    revealStep(session, nodeStep({ canvasId: 'b', path: ['a', 'b'], nodeId: 'q' }));
    expect(session.navigation.getState().breadcrumb.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'a', 'b']);
    expect(session.navigation.getState().savedViewports).toEqual({});

    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });

  it('a step to another canvas while a canvas change is in flight waits for it, and of several waiting only the latest runs', () => {
    revealStep(session, nodeStep());
    session.view.framedCanvasId = 'a';
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    // Back on `a`: it stays on the canvas the navigation names, but a step waits ahead of it.
    revealStep(session, nodeStep({ nodeId: 'z' }));
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['z']);
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'z' }], ...FIT });
  });

  it('a step waiting for a canvas change is dropped when the walk starts over before it would run', () => {
    revealStep(session, nodeStep());
    session.view.framedCanvasId = 'a';
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    // New steps: the list has nothing chosen now.
    session.diff.setState({ steps: [] });

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);
  });

  it('a step waiting for a canvas change is dropped when new change notes start the walk over', () => {
    revealStep(session, nodeStep());
    session.view.framedCanvasId = 'a';
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    session.diff.getState().setChangeNotes([{ address: 'main:x', why: 'New' }]);

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
  });

  it('a step waiting for a canvas change is dropped when its canvas is gone by the time it would run', () => {
    showing(['a', 'b']);
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    session.view.framedCanvasId = ROOT_CANVAS_KEY;
    revealStep(session, nodeStep({ canvasId: 'b', path: ['a', 'b'], nodeId: 'q' }));
    const { project: p } = session.file.getState();
    const canvases = new Map(p!.canvases);
    canvases.delete('b');
    session.file.setState({ project: { ...p!, canvases } });

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('a step that waited for a canvas change closes the details panel over the canvas as it runs, and keeps clear of its inset', () => {
    useUiStore.setState({ rightPanelOverlay: true, rightOverlayOpen: false });
    canvasOfSize(400, 600);
    revealStep(session, nodeStep());
    session.view.framedCanvasId = 'a';
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }), { top: 150 });
    // Opened by a tap while the step waits: the step closes it only when it runs.
    useUiStore.getState().setRightOverlayOpen(true);
    vi.advanceTimersByTime(299);
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);

    vi.advanceTimersByTime(1);
    expect(useUiStore.getState().rightOverlayOpen).toBe(false);
    expect(session.view.walkSelection).toBe('n:x');
    arrive(ROOT_CANVAS_KEY);
    expect(fitView).toHaveBeenLastCalledWith({
      nodes: [{ id: 'x' }],
      duration: expect.any(Number),
      padding: { top: '150px', right: 0.3, bottom: 0.3, left: 0.3 },
    });
  });

  it('a waiting step dropped as no longer wanted leaves the details panel and the walk’s selection as they are', () => {
    useUiStore.setState({ rightPanelOverlay: true, rightOverlayOpen: false });
    revealStep(session, nodeStep());
    session.view.framedCanvasId = 'a';
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }), { top: 150 });
    useUiStore.getState().setRightOverlayOpen(true);
    session.diff.setState({ steps: [] });

    vi.advanceTimersByTime(300);
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);
    expect(session.view.walkSelection).toBe('n:y');
  });

  it('opens the root for a step with an empty path', () => {
    showing(['a']);
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('selects a live edge and fits its source and target', () => {
    revealStep(session, edgeStep());
    arrive('a');
    expect([...session.canvas.getState().selectedEdgeKeys]).toEqual([edgeRefKey(edge)]);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.diff.getState().walkFocus).toBeNull();
    expect(getEdge).toHaveBeenCalledWith(edgeRefKey(edge));
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }, { id: 'z' }], ...FIT });
  });

  it('marks a removed node by its ghost id on its canvas, with nothing selected', () => {
    session.canvas.getState().selectNodes(['y']);
    revealStep(session, nodeStep({ nodeId: 'reports', status: 'removed' }));
    arrive('a');
    expect(session.diff.getState().walkFocus).toEqual({ canvasId: 'a', id: 'reports' });
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.canvas.getState().selectedEdgeKeys.size).toBe(0);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'reports' }], ...FIT });
  });

  it('marks a removed edge by its ghost edge id on its canvas', () => {
    revealStep(session, edgeStep({ status: 'removed' }));
    arrive('a');
    const ghost = `diff-removed-${edgeRefKey(edge)}`;
    expect(session.diff.getState().walkFocus).toEqual({ canvasId: 'a', id: ghost });
    expect(session.canvas.getState().selectedEdgeKeys.size).toBe(0);
    expect(getEdge).toHaveBeenCalledWith(ghost);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }, { id: 'z' }], ...FIT });
  });

  it('turns showRemoved on for a removed step when it is off, and leaves it for a live step', () => {
    session.diff.getState().setFilter({ showRemoved: false });
    revealStep(session, nodeStep({ status: 'modified' }));
    expect(session.diff.getState().filter.showRemoved).toBe(false);
    revealStep(session, nodeStep({ nodeId: 'gone', status: 'removed' }));
    expect(session.diff.getState().filter.showRemoved).toBe(true);
  });

  it('fits a removed node after a tick when it turned the ghosts on', () => {
    showing(['a']);
    session.diff.getState().setFilter({ showRemoved: false });
    revealStep(session, nodeStep({ nodeId: 'gone', status: 'removed' }));
    expect(fitView).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'gone' }], ...FIT });
  });

  it("a later step stops that tick's fit: a stale timer never moves the view", () => {
    showing(['a']);
    session.diff.getState().setFilter({ showRemoved: false });
    revealStep(session, nodeStep({ nodeId: 'gone', status: 'removed' }));
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    vi.runAllTimers();
    expect(fitView).not.toHaveBeenCalled();
    arrive(ROOT_CANVAS_KEY);
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'x' }], ...FIT });
  });

  it('keeps the element clear of a left inset: the fit pads that side by the inset, in px', () => {
    showing(['a']);
    revealStep(session, nodeStep(), { left: 283 });
    expect(fitView).toHaveBeenCalledWith({
      nodes: [{ id: 'y' }],
      duration: expect.any(Number),
      padding: { top: 0.3, right: 0.3, bottom: 0.3, left: '283px' },
    });
  });

  it('keeps the element clear of a top inset: the fit pads the top by the inset, in px', () => {
    showing(['a']);
    canvasOfSize(400, 600);
    revealStep(session, nodeStep(), { top: 150 });
    expect(fitView).toHaveBeenCalledWith({
      nodes: [{ id: 'y' }],
      duration: expect.any(Number),
      padding: { top: '150px', right: 0.3, bottom: 0.3, left: 0.3 },
    });
  });

  it('keeps an inset that leaves a third of the canvas beside it, and at least 120 px', () => {
    showing(['a']);
    canvasOfSize(900, 300);
    revealStep(session, nodeStep(), { left: 600, top: 180 });
    expect(fitView).toHaveBeenLastCalledWith(expect.objectContaining({ padding: { top: '180px', right: 0.3, bottom: 0.3, left: '600px' } }));
  });

  it('drops an inset that would leave too little canvas beside it, and centres the step in the whole canvas', () => {
    showing(['a']);
    // The side list's inset on a 296 px canvas: the step would be centred past the canvas's right edge.
    canvasOfSize(296, 600);
    revealStep(session, nodeStep(), { left: 283 });
    expect(fitView).toHaveBeenLastCalledWith({ nodes: [{ id: 'y' }], ...FIT });
    // Less than a third of the canvas left.
    canvasOfSize(900, 300);
    revealStep(session, nodeStep(), { left: 601 });
    expect(fitView).toHaveBeenLastCalledWith({ nodes: [{ id: 'y' }], ...FIT });
    // A third, but under 120 px.
    revealStep(session, nodeStep(), { top: 181 });
    expect(fitView).toHaveBeenLastCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('drops only the side that leaves too little room', () => {
    showing(['a']);
    canvasOfSize(900, 300);
    revealStep(session, nodeStep(), { left: 283, top: 200 });
    expect(fitView).toHaveBeenLastCalledWith(expect.objectContaining({ padding: { top: 0.3, right: 0.3, bottom: 0.3, left: '283px' } }));
  });

  it("judges the room by the canvas's size when the fit runs: an arrival fit after a resize", () => {
    canvasOfSize(900, 600);
    revealStep(session, nodeStep(), { left: 283 });
    canvasOfSize(296, 600);
    arrive('a');
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('keeps the inset as given on a canvas not laid out yet, which has no size to judge by', () => {
    showing(['a']);
    canvasOfSize(0, 0);
    revealStep(session, nodeStep(), { top: 150 });
    expect(fitView).toHaveBeenLastCalledWith(expect.objectContaining({ padding: { top: '150px', right: 0.3, bottom: 0.3, left: 0.3 } }));
  });

  it("records the selection a live step makes as the walk's, and a removed step none", () => {
    revealStep(session, nodeStep());
    expect(session.view.walkSelection).toBe(selectionKeyOf(session.canvas.getState()));
    expect(session.view.walkSelection).toBe('n:y');
    revealStep(session, edgeStep());
    vi.runAllTimers();
    expect(session.view.walkSelection).toBe(`e:${edgeRefKey(edge)}`);

    session.view.walkSelection = null;
    revealStep(session, nodeStep({ nodeId: 'gone', status: 'removed' }));
    vi.runAllTimers();
    expect(session.view.walkSelection).toBeNull();
  });

  it("records the walk's selection before it selects: anything that hears the selection change finds it recorded", () => {
    showing(['a']);
    const heard: (string | null)[] = [];
    const stop = session.canvas.subscribe((state, prev) => {
      if (state.selectedNodeIds !== prev.selectedNodeIds || state.selectedEdgeKeys !== prev.selectedEdgeKeys) {
        heard.push(session.view.walkSelection);
      }
    });
    revealStep(session, nodeStep());
    revealStep(session, edgeStep());
    stop();
    expect(heard).toEqual(['n:y', `e:${edgeRefKey(edge)}`]);
  });

  it("the walk's record holds while its selection does: the same selection made again keeps it, any other ends it", () => {
    showing(['a']);
    revealStep(session, nodeStep());
    // React Flow reporting the selection back.
    session.canvas.getState().selectNodes(['y']);
    expect(session.view.walkSelection).toBe('n:y');
    session.canvas.getState().selectNodes(['z']);
    expect(session.view.walkSelection).toBeNull();
    // The walk's element selected again by hand is no walk step.
    session.canvas.getState().selectNodes(['y']);
    expect(session.view.walkSelection).toBeNull();
  });

  it('does not fit an edge React Flow does not have', () => {
    getEdge.mockReturnValue(undefined);
    revealStep(session, edgeStep());
    vi.runAllTimers();
    arrive('a');
    expect(fitView).not.toHaveBeenCalled();
  });
});
