import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { revealStep } from '@/lib/revealStep';
import { edgeRefKey } from '@/core/graph/engine';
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
    nodes: [{ id: 'y', type: 'data/database' }, { id: 'z', type: 'data/database' }],
  },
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

beforeEach(async () => {
  vi.useFakeTimers();
  session = createTestSession();
  await openInSession(session, project);
  fitView = vi.fn();
  getEdge = vi.fn((id: string) => (id === edgeRefKey(edge) || id === `diff-removed-${edgeRefKey(edge)}` ? { source: 'y', target: 'z' } : undefined));
  session.view.reactFlow = { fitView, getEdge } as never;
});
afterEach(() => vi.useRealTimers());

describe('revealStep', () => {
  it('opens the path, selects a live node, clears walkFocus and fits it after the canvas renders', () => {
    session.diff.getState().setWalkFocus('stale');
    revealStep(session, nodeStep());

    expect(session.navigation.getState().breadcrumb.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'a']);
    expect(session.navigation.getState().currentCanvasId).toBe('a');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['y']);
    expect(session.diff.getState().walkFocus).toBeNull();
    expect(fitView).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(fitView).toHaveBeenCalledTimes(1);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('fits at once when the canvas is already open', () => {
    session.navigation.getState().openPath(['a']);
    revealStep(session, nodeStep());
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }], ...FIT });
  });

  it('opens the root for a step with an empty path', () => {
    session.navigation.getState().openPath(['a']);
    revealStep(session, nodeStep({ canvasId: ROOT_CANVAS_KEY, path: [], nodeId: 'x' }));
    expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('selects a live edge and fits its source and target', () => {
    revealStep(session, edgeStep());
    vi.runAllTimers();
    expect([...session.canvas.getState().selectedEdgeKeys]).toEqual([edgeRefKey(edge)]);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.diff.getState().walkFocus).toBeNull();
    expect(getEdge).toHaveBeenCalledWith(edgeRefKey(edge));
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'y' }, { id: 'z' }], ...FIT });
  });

  it('marks a removed node by its ghost id, with nothing selected', () => {
    session.canvas.getState().selectNodes(['y']);
    revealStep(session, nodeStep({ nodeId: 'reports', status: 'removed' }));
    vi.runAllTimers();
    expect(session.diff.getState().walkFocus).toBe('reports');
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.canvas.getState().selectedEdgeKeys.size).toBe(0);
    expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: 'reports' }], ...FIT });
  });

  it('marks a removed edge by its ghost edge id', () => {
    revealStep(session, edgeStep({ status: 'removed' }));
    vi.runAllTimers();
    const ghost = `diff-removed-${edgeRefKey(edge)}`;
    expect(session.diff.getState().walkFocus).toBe(ghost);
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
    session.navigation.getState().openPath(['a']);
    session.diff.getState().setFilter({ showRemoved: false });
    revealStep(session, nodeStep({ nodeId: 'gone', status: 'removed' }));
    expect(fitView).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(fitView).toHaveBeenCalledTimes(1);
  });

  it('does not fit an edge React Flow does not have', () => {
    getEdge.mockReturnValue(undefined);
    revealStep(session, edgeStep());
    vi.runAllTimers();
    expect(fitView).not.toHaveBeenCalled();
  });
});
