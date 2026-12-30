import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Canvas } from '@/types';
import type { Session } from '@/session';
import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { parseCanvas } from '@/storage/yamlCodec';
import { createTestSession, openInSession } from '../helpers/session';

// Stub matchMedia for jsdom
const matchMediaMock = vi.fn().mockReturnValue({
  matches: false,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
} as unknown as MediaQueryList);
vi.stubGlobal('matchMedia', matchMediaMock);

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const ROOT_CANVAS_KEY = '__root__';

function makeTestCanvas(nodes: Canvas['nodes'] = [], edges: Canvas['edges'] = []): Canvas {
  return { nodes, edges, entities: [] };
}

describe('diffStore', () => {
  beforeEach(() => {
    // Initialize a minimal project in fileStore
    session.file.getState().initializeEmptyProject('Test');
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, {
      project: { name: 'Test' },
      nodes: [
        { id: 'n1', type: 'compute/service' },
        { id: 'n2', type: 'storage/database' },
      ],
      edges: [{ from: { node: 'n1' }, to: { node: 'n2' } }],
      entities: [],
    });
  });

  it('starts disabled', () => {
    expect(session.diff.getState().enabled).toBe(false);
    expect(session.diff.getState().canvasDiffs.size).toBe(0);
  });

  it('toggle enables then disables', () => {
    // Enable by computing from canvases
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas()],
    ]);
    session.diff.getState().computeFromCanvases(baseCanvases, 'HEAD');
    expect(session.diff.getState().enabled).toBe(true);

    session.diff.getState().disable();
    expect(session.diff.getState().enabled).toBe(false);
    expect(session.diff.getState().canvasDiffs.size).toBe(0);
  });

  it('computeFromCanvases produces a diff', () => {
    // Base has no nodes; current has n1, n2
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas()],
    ]);

    session.diff.getState().computeFromCanvases(baseCanvases, 'HEAD');

    const state = session.diff.getState();
    expect(state.enabled).toBe(true);
    expect(state.baseRef).toBe('HEAD');
    expect(state.canvasDiffs.size).toBe(1);

    const rootDiff = state.canvasDiffs.get(ROOT_CANVAS_KEY);
    expect(rootDiff).toBeDefined();
    expect(rootDiff!.nodes.get('n1')?.status).toBe('added');
    expect(rootDiff!.nodes.get('n2')?.status).toBe('added');
    expect(rootDiff!.summary.nodesAdded).toBe(2);
    expect(rootDiff!.summary.edgesAdded).toBe(1);
  });

  it('computeFromYaml parses and diffs', () => {
    // Base YAML with one node
    const baseYamls = new Map<string, string>([
      [ROOT_CANVAS_KEY, `
nodes:
  - id: n1
    type: compute/service
edges: []
entities: []
`],
    ]);

    session.diff.getState().computeFromYaml(baseYamls, 'HEAD');

    const state = session.diff.getState();
    expect(state.enabled).toBe(true);

    const rootDiff = state.canvasDiffs.get(ROOT_CANVAS_KEY);
    expect(rootDiff).toBeDefined();
    // n1 exists in both → should be unchanged (not in diff map)
    // n2 only in current → added
    expect(rootDiff!.nodes.has('n1')).toBe(false); // unchanged
    expect(rootDiff!.nodes.get('n2')?.status).toBe('added');
  });

  it('getNodeStatus returns correct status', () => {
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas()],
    ]);
    session.diff.getState().computeFromCanvases(baseCanvases);

    expect(session.diff.getState().getNodeStatus(ROOT_CANVAS_KEY, 'n1')).toBe('added');
    expect(session.diff.getState().getNodeStatus(ROOT_CANVAS_KEY, 'nonexistent')).toBeUndefined();
  });

  it('getEdgeStatus returns correct status', () => {
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas()],
    ]);
    session.diff.getState().computeFromCanvases(baseCanvases);

    expect(session.diff.getState().getEdgeStatus(ROOT_CANVAS_KEY, 'n1', 'n2')).toBe('added');
  });

  it('holds nested counts after compute and empties them on disable and clear', () => {
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, {
      project: { name: 'Test' },
      nodes: [{ id: 'sub', ref: 'sub' }],
      edges: [],
      entities: [],
    });
    const { project } = session.file.getState();
    const root = project!.canvases.get(ROOT_CANVAS_KEY)!;
    const sub = { ...root, filePath: 'sub.yaml', data: makeTestCanvas([{ id: 'inner', type: 'compute/service' }]) };
    session.file.setState({ project: { ...project!, canvases: new Map(project!.canvases).set('sub', sub) } });
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas([{ id: 'sub', ref: 'sub' }])],
      ['sub', makeTestCanvas()],
    ]);
    session.diff.getState().computeFromCanvases(baseCanvases);
    expect(session.diff.getState().nestedCounts.get('sub')).toEqual({ added: 1, removed: 0, modified: 0 });

    session.diff.getState().disable();
    expect(session.diff.getState().nestedCounts.size).toBe(0);

    session.diff.getState().computeFromCanvases(baseCanvases);
    expect(session.diff.getState().nestedCounts.size).toBeGreaterThan(0);
    session.diff.getState().clear();
    expect(session.diff.getState().nestedCounts.size).toBe(0);
  });

  it('clear resets all state', () => {
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas()],
    ]);
    session.diff.getState().computeFromCanvases(baseCanvases);
    expect(session.diff.getState().enabled).toBe(true);

    session.diff.getState().clear();
    expect(session.diff.getState().enabled).toBe(false);
    expect(session.diff.getState().canvasDiffs.size).toBe(0);
    expect(session.diff.getState().projectDiff).toBeNull();
  });

  it('filter defaults to showing all', () => {
    const filter = session.diff.getState().filter;
    expect(filter.showAdded).toBe(true);
    expect(filter.showRemoved).toBe(true);
    expect(filter.showModified).toBe(true);
  });

  it('setFilter updates individual filter values', () => {
    session.diff.getState().setFilter({ showRemoved: false });
    expect(session.diff.getState().filter.showRemoved).toBe(false);
    expect(session.diff.getState().filter.showAdded).toBe(true); // unchanged
  });

  it('isVisible respects filter and enabled state', () => {
    // Not enabled
    expect(session.diff.getState().isVisible('added')).toBe(false);

    // Enable
    const baseCanvases = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, makeTestCanvas()],
    ]);
    session.diff.getState().computeFromCanvases(baseCanvases);

    expect(session.diff.getState().isVisible('added')).toBe(true);
    expect(session.diff.getState().isVisible('removed')).toBe(true);

    // Disable showing removed
    session.diff.getState().setFilter({ showRemoved: false });
    expect(session.diff.getState().isVisible('removed')).toBe(false);
    expect(session.diff.getState().isVisible('added')).toBe(true);
  });

  it('handles malformed base YAML gracefully', () => {
    const baseYamls = new Map<string, string>([
      [ROOT_CANVAS_KEY, 'not valid yaml: [[['],
    ]);

    // Should not throw
    session.diff.getState().computeFromYaml(baseYamls, 'HEAD');
    expect(session.diff.getState().enabled).toBe(true);
  });

  it('sets error when no project loaded', () => {
    // A fresh session has no project loaded.
    const fresh = createTestSession();
    const baseCanvases = new Map<string, Canvas>();
    fresh.diff.getState().computeFromCanvases(baseCanvases);

    expect(fresh.diff.getState().error).toBe('No project loaded');
  });

  it('defaults available to false and setAvailable toggles it', () => {
    const store = session.diff.getState();
    expect(session.diff.getState().available).toBe(false);
    store.setAvailable(true);
    expect(session.diff.getState().available).toBe(true);
  });
});

describe('diffStore walk inputs', () => {
  beforeEach(() => {
    session.file.getState().initializeEmptyProject('Test');
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, {
      project: { name: 'Test' },
      nodes: [{ id: 'n1', type: 'compute/service' }],
      edges: [],
      entities: [],
    });
  });
  const compute = () =>
    session.diff.getState().computeFromCanvases(new Map([[ROOT_CANVAS_KEY, makeTestCanvas()]]), 'HEAD');

  it('holds the combined current canvases and the steps after compute, and empties them on disable and clear', () => {
    expect(session.diff.getState().currentCanvases.size).toBe(0);
    expect(session.diff.getState().steps).toEqual([]);
    compute();
    const { currentCanvases, steps } = session.diff.getState();
    expect([...currentCanvases.keys()]).toEqual([ROOT_CANVAS_KEY]);
    expect(currentCanvases.get(ROOT_CANVAS_KEY)!.nodes?.map((n) => n.id)).toEqual(['n1']);
    expect(steps).toEqual([
      expect.objectContaining({ kind: 'node', canvasId: ROOT_CANVAS_KEY, nodeId: 'n1', status: 'added', path: [] }),
    ]);
    session.diff.getState().disable();
    expect(session.diff.getState().currentCanvases.size).toBe(0);
    expect(session.diff.getState().steps).toEqual([]);
    compute();
    session.diff.getState().clear();
    expect(session.diff.getState().currentCanvases.size).toBe(0);
    expect(session.diff.getState().steps).toEqual([]);
  });

  it('keeps changeNotes across clear and disable, and replaces them on setChangeNotes', () => {
    expect(session.diff.getState().changeNotes).toEqual([]);
    const a = [{ address: 'x', why: 'one' }];
    session.diff.getState().setChangeNotes(a);
    compute();
    session.diff.getState().disable();
    expect(session.diff.getState().changeNotes).toBe(a);
    session.diff.getState().clear();
    expect(session.diff.getState().changeNotes).toBe(a);
    const b = [{ address: 'y', why: 'two' }];
    session.diff.getState().setChangeNotes(b);
    expect(session.diff.getState().changeNotes).toBe(b);
  });

  it("clears the walk's focus waiting on the view whenever the walk starts over, and leaves a reveal's", () => {
    const walkStep = { canvasId: ROOT_CANVAS_KEY, fit: () => {}, walk: true };
    const resets = [
      () => compute(),
      () => session.diff.getState().setChangeNotes([{ address: 'main:n1', why: 'New' }]),
      () => session.diff.getState().disable(),
      () => session.diff.getState().clear(),
    ];
    for (const reset of resets) {
      session.view.focus = walkStep;
      reset();
      expect(session.view.focus).toBeNull();
    }
    const reveal = { canvasId: ROOT_CANVAS_KEY, fit: () => {} };
    session.view.focus = reveal;
    compute();
    expect(session.view.focus).toBe(reveal);
  });

  it('clears walkFocus whenever the walk starts over: new steps, new notes, disable and clear', () => {
    const mark = { canvasId: ROOT_CANVAS_KEY, id: 'n1' };
    expect(session.diff.getState().walkFocus).toBeNull();
    session.diff.getState().setWalkFocus(mark);
    expect(session.diff.getState().walkFocus).toEqual(mark);
    compute();
    expect(session.diff.getState().walkFocus).toBeNull();
    session.diff.getState().setWalkFocus(mark);
    session.diff.getState().setChangeNotes([{ address: 'main:n1', why: 'New' }]);
    expect(session.diff.getState().walkFocus).toBeNull();
    session.diff.getState().setWalkFocus(mark);
    session.diff.getState().disable();
    expect(session.diff.getState().walkFocus).toBeNull();
    session.diff.getState().setWalkFocus(mark);
    session.diff.getState().clear();
    expect(session.diff.getState().walkFocus).toBeNull();
  });
});

describe('diffStore steps of an extending project', () => {
  const core = (db: string) => ({
    apiVersion: 'archcanvas/v1',
    project: { name: 'Core' },
    nodes: [
      { id: 'api', type: 'compute/service' },
      { id: 'db', type: 'data/database', displayName: db },
    ],
  });
  const root = (nodes: unknown[]) => ({
    apiVersion: 'archcanvas/v1',
    extends: 'core',
    projects: { core: { git: 'https://github.com/acme/core', rev: 'a'.repeat(40) } },
    nodes,
  });

  it('lists a modified base node before the node the patch adds', async () => {
    const baseFs = new InMemoryFileSystem('core');
    baseFs.seed({ 'archcanvas/main.yaml': stringify(core('Same')) });
    session.base.getState().setOpenerOverride(async () => baseFs);
    await openInSession(session, { 'archcanvas/main.yaml': root([{ id: 'x', add: true, type: 'data/cache' }]) });
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));

    const own = new Map<string, Canvas>([[ROOT_CANVAS_KEY, parseCanvas(stringify(root([]))).data]]);
    const olderBase = new Map<string, Canvas>([[ROOT_CANVAS_KEY, parseCanvas(stringify(core('Older'))).data]]);
    session.diff.getState().computeFromCanvases(own, 'baseline', { name: 'core', canvases: olderBase });

    expect(
      session.diff.getState().steps.map((s) => (s.kind === 'node' ? [s.nodeId, s.status, s.path] : null)),
    ).toEqual([
      ['db', 'modified', []],
      ['x', 'added', []],
    ]);
  });
});
