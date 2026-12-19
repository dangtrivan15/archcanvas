import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { PatchCanvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { usePlacementStore } from '@/store/placementStore';
import { getCombined } from '@/store/combinedCanvas';
import { applyLayout } from '@/components/canvas/applyLayout';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const baseRoot = c({
  nodes: [
    { id: 'api', type: 'compute/service', position: { x: 0, y: 0 } },
    { id: 'db', type: 'data/database' },
  ],
});

function open(patch: Canvas) {
  const loaded = { filePath: '.archcanvas/main.yaml', data: patch };
  useFileStore.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
      byFile: new Map([['.archcanvas/main.yaml', loaded]]),
      errors: [],
      extends: 'core',
    } as never,
    dirtyCanvases: new Set(),
  });
  useBaseStore.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]), version: 1 });
}

const patchData = () => useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
const entry = (id: string) => patchData().nodes!.find((n) => n.id === id) as { position?: unknown };

describe('graphStore on a combined canvas', () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.setState({ results: new Map(), displayed: new Map() });
  });

  it('updateNodePosition on a base node is refused and writes nothing', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'compute/service' }] }));
    const before = patchData();
    const undo = useHistoryStore.getState().undoStack.length;
    usePlacementStore.setState({ displayed: new Map([[ROOT_CANVAS_KEY, new Map([['mine', { x: 5, y: 5 }]])]]) });

    for (const id of ['api', 'db']) {
      const r = useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, id, { x: 9, y: 9 });
      expect(r).toEqual({ ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: id } });
    }
    expect(patchData()).toBe(before);
    expect(useHistoryStore.getState().undoStack.length).toBe(undo);
  });

  it('a drag of an added node pins only added nodes', () => {
    open(c({
      nodes: [
        { id: 'api', description: 'x' },
        { id: 'a1', add: true, type: 'compute/service' },
        { id: 'a2', add: true, type: 'compute/service' },
      ],
    }));
    usePlacementStore.setState({
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([
        ['api', { x: 1, y: 1 }], ['a1', { x: 2, y: 2 }], ['a2', { x: 3, y: 3 }],
      ])]]),
    });
    const r = useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'a1', { x: 40, y: 50 });
    expect(r.ok).toBe(true);
    expect(entry('a1').position).toMatchObject({ x: 40, y: 50 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 3 });
    expect(entry('api').position).toBeUndefined();
  });
});

describe('positions in the view shown before the base is ready (1A)', () => {
  const fallback = (status: 'loading' | 'failed') =>
    useBaseStore.setState({ status, baseName: 'core', canvases: new Map(), version: 1 });

  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.setState({ results: new Map(), displayed: new Map() });
  });

  it('a drag of an entry without add: true is refused and writes nothing', () => {
    for (const status of ['loading', 'failed'] as const) {
      open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'svc', ref: 'svc.yaml' }] }));
      fallback(status);
      const before = patchData();
      for (const id of ['api', 'svc']) {
        expect(useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, id, { x: 500, y: 500 })).toEqual({
          ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: id },
        });
      }
      expect(patchData()).toBe(before);
      expect(useHistoryStore.getState().undoStack).toHaveLength(0);
    }
  });

  it('once the base is ready, the base node is drawn where the base puts it', () => {
    open(c({ nodes: [{ id: 'api', description: 'mine' }] }));
    fallback('failed');
    useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'api', { x: 500, y: 500 });
    useBaseStore.setState({ status: 'ready', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]), version: 2 });
    const api = getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === 'api')!;
    expect(api.position).toEqual({ x: 0, y: 0 });
  });

  it('an entry this project adds still moves, and pins no base entry', () => {
    open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'a1', add: true, type: 'compute/service' }, { id: 'a2', add: true, type: 'compute/service' }] }));
    fallback('failed');
    usePlacementStore.setState({
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([['api', { x: 1, y: 1 }], ['a1', { x: 2, y: 2 }], ['a2', { x: 3, y: 3 }]])]]),
    });
    expect(useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'a1', { x: 40, y: 50 }).ok).toBe(true);
    expect(entry('a1').position).toMatchObject({ x: 40, y: 50 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 3 });
    expect(entry('api').position).toBeUndefined();
  });

  it('Auto Layout writes no position for a base entry', () => {
    open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'a1', add: true, type: 'compute/service' }] }));
    fallback('failed');
    applyLayout(ROOT_CANVAS_KEY, new Map([['api', { x: 7, y: 7 }], ['a1', { x: 1, y: 2 }]]));
    expect(entry('api').position).toBeUndefined();
    expect(entry('a1').position).toMatchObject({ x: 1, y: 2 });
  });

  it('a project that extends nothing moves every node as before', () => {
    const loaded = { filePath: '.archcanvas/main.yaml', data: c({ nodes: [{ id: 'api', type: 'compute/service' }] }) };
    useFileStore.setState({
      project: { root: loaded, canvases: new Map([[ROOT_CANVAS_KEY, loaded]]), byFile: new Map([[loaded.filePath, loaded]]), errors: [] } as never,
      dirtyCanvases: new Set(),
    });
    useBaseStore.getState().reset();
    expect(useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'api', { x: 5, y: 6 }).ok).toBe(true);
    expect(entry('api').position).toMatchObject({ x: 5, y: 6 });
  });
});

describe('isBaseOwnedEntry with a combined canvas', () => {
  it('decides by origin, not by add', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'compute/service' }] }));
    const project = useFileStore.getState().project!;
    const combined = getCombined(ROOT_CANVAS_KEY)!;
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'api' } as never, combined)).toBe(true);
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'mine', add: true } as never, combined)).toBe(false);
    // An entry the combined canvas does not hold falls back to the add rule.
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'zzz' } as never, combined)).toBe(true);
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'zzz', add: true } as never, combined)).toBe(false);
  });
});

describe('Auto Layout on a combined canvas', () => {
  it('writes positions for added nodes only, in one undo step', () => {
    open(c({
      nodes: [
        { id: 'api', description: 'x' },
        { id: 'a1', add: true, type: 'compute/service' },
        { id: 'a2', add: true, type: 'compute/service' },
      ],
    }));
    useHistoryStore.getState().clear();
    usePlacementStore.setState({ results: new Map(), displayed: new Map() });
    const before = useHistoryStore.getState().undoStack.length;

    // What layoutAddedNodes returns: added nodes only. A stray base id writes nothing.
    applyLayout(ROOT_CANVAS_KEY, new Map([['a1', { x: 1, y: 2 }], ['a2', { x: 3, y: 4 }], ['db', { x: 9, y: 9 }]]));

    expect(entry('a1').position).toMatchObject({ x: 1, y: 2 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 4 });
    expect(entry('api').position).toBeUndefined();
    expect(patchData().nodes!.map((n) => n.id)).toEqual(['api', 'a1', 'a2']);
    expect(useHistoryStore.getState().undoStack.length).toBe(before + 1);
    useHistoryStore.getState().undo();
    expect(entry('a1').position).toBeUndefined();
    expect(entry('a2').position).toBeUndefined();
  });
});

describe('graphStore writes edits on a combined canvas as patch entries', () => {
  const withEdges = c({
    nodes: [
      { id: 'api', type: 'compute/service', position: { x: 0, y: 0 } },
      { id: 'db', type: 'data/database' },
    ],
    edges: [{ from: { node: 'api' }, to: { node: 'db' }, protocol: 'sql' }],
  });

  function openWith(patch: Canvas, baseCanvas: Canvas = withEdges) {
    open(patch);
    useBaseStore.setState({ canvases: new Map([[ROOT_CANVAS_KEY, baseCanvas]]), version: 2 });
    useHistoryStore.getState().clear();
  }

  const dirty = () => useFileStore.getState().dirtyCanvases.has(ROOT_CANVAS_KEY);

  // Whatever a test leaves in the patch must load again as a patch file.
  afterEach(() => {
    const parsed = PatchCanvas.safeParse(patchData());
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
  });
  const shownNode = (id: string) => getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === id) as Record<string, unknown>;

  it('an edit to a base node then one undo restores the patch exactly and the canvas is clean', () => {
    const before = c({ nodes: [{ id: 'api', description: 'mine', 'x-k': { a: 1 } }] });
    openWith(before);

    expect(useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'api', { displayName: 'Gateway' }).ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'api', description: 'mine', 'x-k': { a: 1 }, displayName: 'Gateway' }]);
    expect(shownNode('api')).toMatchObject({ type: 'compute/service', displayName: 'Gateway' });
    expect(dirty()).toBe(true);

    useHistoryStore.getState().undo();
    expect(patchData()).toEqual(before);
    expect(shownNode('api')).not.toHaveProperty('displayName');
    expect(dirty()).toBe(false);

    // An entry the edit created is deleted again by one undo.
    expect(useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'db', { description: 'store' }).ok).toBe(true);
    expect(patchData().nodes).toContainEqual({ id: 'db', description: 'store' });
    useHistoryStore.getState().undo();
    expect(patchData()).toEqual(before);
    expect(dirty()).toBe(false);
  });

  it('delete a base node then undo restores the remove entry and the dropped edge entries in one step', () => {
    const before = c({
      nodes: [{ id: 'db', description: 'x' }, { id: 'cache', type: 'data/cache', add: true }],
      edges: [
        { from: { node: 'api' }, to: { node: 'db' }, label: 'reads' },
        { from: { node: 'cache' }, to: { node: 'db' }, add: true },
      ],
    });
    openWith(before);
    const depth = useHistoryStore.getState().undoStack.length;

    expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, 'db').ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'db', remove: true }, { id: 'cache', type: 'data/cache', add: true }]);
    expect(patchData().edges).toEqual([]);
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.map((n) => n.id)).toEqual(['api', 'cache']);
    expect(useHistoryStore.getState().undoStack.length).toBe(depth + 1);

    useHistoryStore.getState().undo();
    expect(patchData()).toEqual(before);
    expect(dirty()).toBe(false);
  });

  it('delete two own members of a zone in one batch then Undo and Redo move node, edges and lists together', () => {
    const zbase = c({ nodes: [{ id: 'api', type: 'compute/service' }, { id: 'z', type: 'zone/group', contains: ['api'] }] });
    const before = c({
      nodes: [
        { id: 'a', add: true, type: 'compute/service' },
        { id: 'b', add: true, type: 'compute/service' },
        { id: 'z', contains: { append: ['a', 'b'] } },
      ],
      edges: [{ from: { node: 'a' }, to: { node: 'b' }, add: true }],
    });
    openWith(before, zbase);
    const depth = useHistoryStore.getState().undoStack.length;
    const h = useHistoryStore.getState();
    h.beginBatch();
    expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, 'a').ok).toBe(true);
    expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, 'b').ok).toBe(true);
    h.commitBatch();
    const after = patchData();
    expect(after).toEqual(c({ nodes: [], edges: [] }));
    expect(shownNode('z').contains).toEqual(['api']);
    expect(useHistoryStore.getState().undoStack.length).toBe(depth + 1);

    useHistoryStore.getState().undo();
    expect(patchData()).toEqual(before);
    useHistoryStore.getState().redo();
    expect(patchData()).toEqual(after);
  });

  it('delete two own zones named by acceptsFrom and a root default is one undo step, Undo and Redo exact', () => {
    const zbase = c({ nodes: [{ id: 'z', type: 'zone/group', trust: 'low' }] });
    const before = c({
      default: 'a',
      nodes: [
        { id: 'a', add: true, type: 'zone/group', trust: 'x' },
        { id: 'b', add: true, type: 'zone/group', trust: 'y' },
        { id: 'z', acceptsFrom: { append: ['a', 'b'] } },
        { id: 'w', add: true, type: 'zone/group', trust: 'w', acceptsFrom: ['a', 'b', 'z'] },
      ],
    });
    openWith(before, zbase);
    const depth = useHistoryStore.getState().undoStack.length;
    const h = useHistoryStore.getState();
    h.beginBatch();
    expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, 'a').ok).toBe(true);
    expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, 'b').ok).toBe(true);
    h.commitBatch();
    const after = patchData();
    expect(after).toEqual(c({ nodes: [{ id: 'z', acceptsFrom: [] }, { id: 'w', add: true, type: 'zone/group', trust: 'w', acceptsFrom: ['z'] }] }));
    expect(shownNode('z').acceptsFrom).toEqual([]);
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.default).toBeUndefined();
    expect(useHistoryStore.getState().undoStack.length).toBe(depth + 1);

    useHistoryStore.getState().undo();
    expect(patchData()).toEqual(before);
    useHistoryStore.getState().redo();
    expect(patchData()).toEqual(after);
  });

  it('edits route to today\'s ops when the base is not ready', () => {
    const before = c({ nodes: [{ id: 'api', description: 'mine' }] });
    openWith(before);
    useBaseStore.setState({ status: 'loading', canvases: new Map() });

    // Today: an op on an id the patch file does not hold fails, and an entry is edited as is.
    expect(useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'db', { displayName: 'x' })).toEqual({
      ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: 'db' },
    });
    expect(useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'api', { description: undefined }).ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'api', description: undefined }]);
    expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, 'api').ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'api', remove: true }]);
  });

  describe.each(['failed', 'loading'] as const)('a delete or contains edit while the base is %s', (status) => {
    const notReady = () => useBaseStore.setState({ status, canvases: new Map() });
    const remove = (id: string) => useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, id);

    it("deleting a base node's entry writes remove: true and the node stays gone when the base loads", () => {
      open(c({ nodes: [{ id: 'api', description: 'mine' }] }));
      notReady();
      expect(remove('api').ok).toBe(true);
      expect(patchData().nodes).toEqual([{ id: 'api', remove: true }]);

      useBaseStore.setState({ status: 'ready', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]) });
      const shown = getCombined(ROOT_CANVAS_KEY)!.canvas;
      expect((shown.nodes ?? []).map((n) => n.id)).toEqual(['db']);
      expect(shown.edges ?? []).toEqual([]);
    });

    it('the fallback delete writes the same patch file as the base-ready delete', () => {
      const patch = {
        nodes: [
          { id: 'api', description: 'mine' },
          { id: 'mine', add: true, type: 'compute/service' },
        ],
        edges: [
          { from: { node: 'api' }, to: { node: 'mine' }, add: true },
          { from: { node: 'db' }, to: { node: 'api' }, remove: true },
          { from: { node: 'db' }, to: { node: 'mine' }, add: true },
        ],
      };
      open(c(JSON.parse(JSON.stringify(patch))));
      expect(remove('api').ok).toBe(true);
      const ready = patchData();

      open(c(JSON.parse(JSON.stringify(patch))));
      notReady();
      expect(remove('api').ok).toBe(true);
      expect(patchData()).toEqual(ready);
    });

    it('an add: true entry still just disappears', () => {
      open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'mine', add: true, type: 'compute/service' }] }));
      notReady();
      expect(remove('mine').ok).toBe(true);
      expect(patchData().nodes).toEqual([{ id: 'api', description: 'mine' }]);
    });

    it('a bare contains list on a base node\'s entry is refused while the base is not ready', () => {
      open(c({ nodes: [{ id: 'api', description: 'mine' }] }));
      notReady();
      const before = patchData();
      expect(useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'api', { contains: ['db'] })).toEqual({
        ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId: 'api' },
      });
      expect(patchData()).toBe(before);
      expect(useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'api', { contains: { append: ['db'] } }).ok).toBe(true);
    });
  });

  it('addNode, createSubsystem and addEntity refuse a name the combined canvas already shows', () => {
    openWith(c({ entities: [] }), c({ ...withEdges, entities: [{ name: 'User' }] }));
    const depth = useHistoryStore.getState().undoStack.length;

    expect(useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'db', type: 'data/database', position: { x: 1, y: 1 } })).toEqual({
      ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'db' },
    });
    expect(useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'api', type: 'compute/service' })).toEqual({
      ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'api' },
    });
    expect(useFileStore.getState().getCanvas('api')).toBeUndefined();
    expect(useGraphStore.getState().addEntity(ROOT_CANVAS_KEY, { name: 'User' })).toEqual({
      ok: false, error: { code: 'DUPLICATE_ENTITY', name: 'User' },
    });
    expect(useHistoryStore.getState().undoStack.length).toBe(depth);

    expect(useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'cache', type: 'data/cache' }).ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'cache', type: 'data/cache', add: true }]);
  });

  it('addEdge between two base nodes writes an add: true edge entry', () => {
    openWith(c({}));
    expect(useGraphStore.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'db' }, to: { node: 'api' } }).ok).toBe(true);
    expect(patchData().edges).toEqual([{ from: { node: 'db' }, to: { node: 'api' }, add: true }]);
    expect(useGraphStore.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } })).toEqual({
      ok: false, error: { code: 'DUPLICATE_EDGE', from: 'api', to: 'db' },
    });
  });

  it('a subsystem this project adds is a full canvas: its edits go to its data as they are', () => {
    const root = { filePath: '.archcanvas/main.yaml', data: c({ nodes: [{ id: 'extra', ref: 'extra.yaml', add: true }] }) };
    const extra = { filePath: '.archcanvas/extra.yaml', data: c({ nodes: [{ id: 'w', type: 'compute/worker' }] }) };
    useFileStore.setState({
      project: {
        root,
        canvases: new Map([[ROOT_CANVAS_KEY, root], ['extra', extra]]),
        byFile: new Map([[root.filePath, root], [extra.filePath, extra]]),
        errors: [],
        extends: 'core',
      } as never,
      dirtyCanvases: new Set(),
    });
    useBaseStore.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT_CANVAS_KEY, withEdges]]), version: 3 });

    expect(useGraphStore.getState().updateNode('extra', 'w', { displayName: 'Worker' }).ok).toBe(true);
    expect(useFileStore.getState().getCanvas('extra')!.data.nodes).toEqual([{ id: 'w', type: 'compute/worker', displayName: 'Worker' }]);
  });

  it('delete a base edge, then draw it again: the patch is back to its prior state and the edge shows', () => {
    const before = c({ edges: [{ from: { node: 'db' }, to: { node: 'api' }, add: true }] });
    openWith(before);
    expect(useGraphStore.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } }).ok).toBe(true);
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.edges!.some((e) => e.from.node === 'api' && e.to.node === 'db')).toBe(false);

    expect(useGraphStore.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } }).ok).toBe(true);
    expect(patchData()).toEqual(before);
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.edges).toContainEqual({ from: { node: 'api' }, to: { node: 'db' }, protocol: 'sql' });
  });

  it('updateEdge, removeEdge, updateEntity and removeEntity on base items write patch entries', () => {
    openWith(c({}), c({ ...withEdges, entities: [{ name: 'User' }] }));
    useGraphStore.getState().updateEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } }, { label: 'reads' });
    expect(patchData().edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, label: 'reads' }]);
    useGraphStore.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } });
    expect(patchData().edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, remove: true }]);
    useGraphStore.getState().updateEntity(ROOT_CANVAS_KEY, 'User', { description: 'd' });
    expect(patchData().entities).toEqual([{ name: 'User', description: 'd' }]);
    useGraphStore.getState().removeEntity(ROOT_CANVAS_KEY, 'User');
    expect(patchData().entities).toEqual([{ name: 'User', remove: true }]);
  });

  it('updateEdge and removeEdge on one of two base edges that differ by port touch only that edge', () => {
    const p1 = { from: { node: 'api', port: 'p1' }, to: { node: 'db' } };
    const p2 = { from: { node: 'api', port: 'p2' }, to: { node: 'db' } };
    openWith(c({}), c({ ...withEdges, edges: [p1, p2] }));

    expect(useGraphStore.getState().updateEdge(ROOT_CANVAS_KEY, p2, { label: 'second' }).ok).toBe(true);
    expect(patchData().edges).toEqual([{ ...p2, label: 'second' }]);
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.edges).toEqual([p1, { ...p2, label: 'second' }]);

    expect(useGraphStore.getState().removeEdge(ROOT_CANVAS_KEY, p2).ok).toBe(true);
    expect(patchData().edges).toEqual([{ ...p2, remove: true }]);
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.edges).toEqual([p1]);
  });
});

describe('deleting own nodes while the base is not ready', () => {
  const zoneBase = c({
    default: 'y',
    nodes: [
      { id: 'y', type: 'compute/service' },
      { id: 'bz', type: 'zone/trust-zone', contains: ['y'] },
      { id: 'svc', type: 'compute/service' },
    ],
  });
  const patch = () =>
    c({
      default: 'mz',
      nodes: [
        { id: 'mz', add: true, type: 'zone/trust-zone', contains: ['m1'] },
        { id: 'm1', add: true, type: 'compute/service' },
        { id: 'bz', acceptsFrom: { append: ['mz'] } },
        { id: 'svc', contains: { append: ['m1'] } },
      ],
    });
  const loadBase = (status: 'ready' | 'failed') =>
    useBaseStore.setState({
      status,
      baseName: 'core',
      canvases: status === 'ready' ? new Map([[ROOT_CANVAS_KEY, zoneBase]]) : new Map(),
      version: 1,
    });

  /** Deletes the two own nodes, then loads the base and reads the combined canvas. */
  function run(status: 'ready' | 'failed') {
    useHistoryStore.getState().clear();
    open(patch());
    loadBase(status);
    for (const id of ['mz', 'm1']) expect(useGraphStore.getState().removeNode(ROOT_CANVAS_KEY, id).ok).toBe(true);
    const written = patchData() as unknown as { default?: unknown; edges?: unknown; nodes: { id: string }[] };
    loadBase('ready');
    const canvas = getCombined(ROOT_CANVAS_KEY)!.canvas as unknown as { default?: string; nodes: Record<string, unknown>[] };
    const node = (id: string) => canvas.nodes.find((n) => n.id === id)!;
    return { written, resolved: { default: canvas.default, bzAcceptsFrom: node('bz').acceptsFrom, svcContains: node('svc').contains, bzContains: node('bz').contains } };
  }

  it('resolves as it does with the base ready: closed acceptsFrom, still a zone, no default', () => {
    const ready = run('ready');
    const failed = run('failed');
    expect(ready.resolved).toEqual({ default: undefined, bzAcceptsFrom: [], svcContains: [], bzContains: ['y'] });
    expect(failed.resolved).toEqual(ready.resolved);
  });

  it('writes no empty entry and no edges key, and clears the default with null', () => {
    const { written } = run('failed');
    expect(written.default).toBeNull();
    expect('edges' in written).toBe(false);
    expect(written.nodes.map((n) => n.id)).toEqual(['bz', 'svc']);
    expect(written.nodes).toEqual([
      { id: 'bz', acceptsFrom: { append: [] } },
      { id: 'svc', contains: { append: [] } },
    ]);
  });
});
