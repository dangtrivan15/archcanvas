import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { revealCanvas, revealNode } from '@/lib/revealNode';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { registerCanvasCommands, type CanvasCommand, type Session } from '@/session';
import { createTestSession, openInSession } from '../../helpers/session';

const project = {
  'archcanvas/main.yaml': {
    apiVersion: 'archcanvas/v1',
    project: { name: 'Test' },
    nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'x', type: 'data/database' }],
  },
  'archcanvas/a.yaml': { id: 'a', type: 'compute/service', nodes: [{ id: 'y', type: 'data/database' }, { id: 'w', type: 'data/database' }] },
};

let session: Session;
let fitView: ReturnType<typeof vi.fn>;
let getNode: ReturnType<typeof vi.fn>;
let command: Mock<(command: CanvasCommand) => void>;
const NODE_FIT = (id: string) => ({ nodes: [{ id }], duration: expect.any(Number), padding: 0.3 });
/** The view on screen when a reveal leaves the canvas shown. */
const SHOWN = { x: 5, y: 6, zoom: 0.8 };

beforeEach(async () => {
  vi.useFakeTimers();
  session = createTestSession();
  await openInSession(session, project);
  fitView = vi.fn();
  // React Flow has every node of both canvases, unless a test says otherwise.
  getNode = vi.fn((id: string) => ({ id }));
  session.view.reactFlow = { fitView, getNode, getViewport: () => SHOWN } as never;
  // The root is on screen and its arrival fit has run, as the canvas leaves it.
  session.view.framedCanvasId = ROOT_CANVAS_KEY;
  command = vi.fn<(command: CanvasCommand) => void>();
  registerCanvasCommands(session.view, command);
});
afterEach(() => vi.useRealTimers());

describe('revealNode', () => {
  it("on another canvas: opens it, selects the node, and leaves the fit to that canvas's arrival", () => {
    revealNode(session, 'a', 'y');

    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);
    vi.runAllTimers();
    expect(fitView).not.toHaveBeenCalled();
    expect(session.view.focus?.canvasId).toBe('a');
    session.view.focus!.fit();
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith(NODE_FIT('y'));
  });

  it('a node gone by the time its canvas arrives (new files dropped it): fits the whole canvas, not empty space', () => {
    revealNode(session, 'a', 'y');
    getNode.mockReturnValue(undefined);
    session.view.focus!.fit();

    expect(getNode).toHaveBeenCalledWith('y');
    expect(fitView).not.toHaveBeenCalled();
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
  });

  it('on the canvas shown: selects and fits the node at once, and leaves nothing waiting', () => {
    revealNode(session, ROOT_CANVAS_KEY, 'x');

    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['x']);
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith(NODE_FIT('x'));
    expect(session.view.focus).toBeNull();
  });

  it("on the canvas shown, replacing a walk step's target keeps it the walk's: the walk starting over drops it", () => {
    session.view.focus = { canvasId: ROOT_CANVAS_KEY, fit: vi.fn(), walk: true };
    revealNode(session, ROOT_CANVAS_KEY, 'x');
    expect(session.view.focus?.walk).toBe(true);

    session.diff.getState().setChangeNotes([{ address: 'main:x', why: 'New' }]);
    expect(session.view.focus).toBeNull();
  });

  it("on the canvas shown: replaces a target still waiting for that canvas's arrival fit, which frames this one", () => {
    const earlier = vi.fn();
    session.view.focus = { canvasId: ROOT_CANVAS_KEY, fit: earlier };
    revealNode(session, ROOT_CANVAS_KEY, 'x');

    session.view.focus!.fit();
    expect(earlier).not.toHaveBeenCalled();
    expect(fitView).toHaveBeenCalledTimes(2);
    expect(fitView).toHaveBeenLastCalledWith(NODE_FIT('x'));
  });

  it("two reveals on another canvas in one tick: the second's target waits for that canvas's arrival too, and nothing is fitted on the canvas still shown", () => {
    revealNode(session, 'a', 'y');
    revealNode(session, 'a', 'w');

    expect(fitView).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['w']);
    session.view.focus!.fit();
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith(NODE_FIT('w'));
  });

  it("on the canvas shown before its arrival fit has run: leaves the fit to that arrival, which would frame the whole canvas over one made now", () => {
    session.view.framedCanvasId = null;
    revealNode(session, ROOT_CANVAS_KEY, 'x');

    expect(fitView).not.toHaveBeenCalled();
    expect(session.view.focus?.canvasId).toBe(ROOT_CANVAS_KEY);
    session.view.focus!.fit();
    expect(fitView).toHaveBeenCalledWith(NODE_FIT('x'));
  });

  it('on another canvas: saves the view of the canvas left, so a return there restores it', () => {
    revealNode(session, 'a', 'y');
    expect(session.navigation.getState().savedViewports[ROOT_CANVAS_KEY]).toEqual(SHOWN);
  });

  it('on another canvas, while that canvas is still to be framed: saves nothing, as there is no view of it yet', () => {
    session.view.framedCanvasId = null;
    revealNode(session, 'a', 'y');
    expect(session.navigation.getState().savedViewports).toEqual({});
  });

  it("a reveal on another canvas while an earlier reveal's canvas change is in flight waits for it, and only the latest waiting runs", () => {
    revealNode(session, 'a', 'y');
    // The canvas has arrived, as it does long before the move's hold ends.
    session.view.framedCanvasId = 'a';
    revealNode(session, ROOT_CANVAS_KEY, 'x');
    revealCanvas(session, ROOT_CANVAS_KEY);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    // Only the canvas reveal ran: nothing is selected on the root, and its whole-canvas fit waits for the root's arrival.
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    // `a` was only just reached, by the reveal before: its view on screen is that reveal's, still settling, not one
    // to come back to.
    expect(session.navigation.getState().savedViewports.a).toBeUndefined();
    session.view.focus!.fit();
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
    expect(fitView).not.toHaveBeenCalled();
  });

  it('a reveal waiting for a canvas change is dropped when its node is gone by the time it would run', () => {
    revealNode(session, 'a', 'y');
    session.view.framedCanvasId = 'a';
    revealNode(session, ROOT_CANVAS_KEY, 'x');
    editCanvas(ROOT_CANVAS_KEY, (nodes) => nodes.filter((n) => n.id !== 'x'));

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);
    expect(session.view.focus?.canvasId).toBe('a');
  });

  it('a reveal waiting for a canvas change is dropped when its canvas is gone by the time it would run', () => {
    session.navigation.getState().openPath(['a']);
    session.view.framedCanvasId = 'a';
    revealNode(session, ROOT_CANVAS_KEY, 'x');
    session.view.framedCanvasId = ROOT_CANVAS_KEY;
    revealCanvas(session, 'a');
    const { project: p } = session.file.getState();
    const canvases = new Map(p!.canvases);
    canvases.delete('a');
    session.file.setState({ project: { ...p!, canvases } });

    vi.advanceTimersByTime(300);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });
});

/** Gives the project's `canvasId` the nodes `edit` makes of its own, as new files would. */
function editCanvas(canvasId: string, edit: (nodes: { id: string }[]) => { id: string }[]): void {
  const { project: p } = session.file.getState();
  const canvases = new Map(p!.canvases);
  const loaded = canvases.get(canvasId)!;
  canvases.set(canvasId, { ...loaded, data: { ...loaded.data, nodes: edit(loaded.data.nodes ?? []) as never } });
  session.file.setState({ project: { ...p!, canvases } });
}

describe('revealCanvas', () => {
  it("on another canvas: opens it, and leaves a whole-canvas fit for that canvas's arrival", () => {
    revealCanvas(session, 'a');

    expect(session.navigation.getState().currentCanvasId).toBe('a');
    vi.runAllTimers();
    expect(command).not.toHaveBeenCalled();
    expect(session.view.focus?.canvasId).toBe('a');
    session.view.focus!.fit();
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
    expect(fitView).not.toHaveBeenCalled();
  });

  it('on the canvas shown: fits it at once, and leaves nothing waiting', () => {
    revealCanvas(session, ROOT_CANVAS_KEY);

    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith({ type: 'fit-view' });
    expect(session.view.focus).toBeNull();
  });
});
