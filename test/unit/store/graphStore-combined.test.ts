import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { PatchCanvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { getCombined } from '@/store/combinedCanvas';
import { applyLayout } from '@/components/canvas/applyLayout';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';
import { stackRegistry } from '../../helpers/stackTypes';
import { writeRefusalText } from '@/store/writeRefusal';
import { baseJobsRefusal } from '@/store/graphStore';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const baseRoot = c({
  nodes: [
    { id: 'api', type: 'compute/service', position: { x: 0, y: 0 } },
    { id: 'db', type: 'data/database' },
  ],
});

function open(patch: Canvas) {
  const loaded = { filePath: 'archcanvas/main.yaml', data: patch };
  session.file.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
      byFile: new Map([['archcanvas/main.yaml', loaded]]),
      errors: [],
      extends: 'core',
    } as never,
    dirtyCanvases: new Set(),
  });
  session.base.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]), version: 1 });
}

const patchData = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
const entry = (id: string) => patchData().nodes!.find((n) => n.id === id) as { position?: unknown };

describe('graphStore on a combined canvas', () => {
  beforeEach(() => {
    session.history.getState().clear();
    session.placement.setState({ results: new Map(), displayed: new Map() });
  });

  it('updateNodePosition on a base node is refused and writes nothing', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'compute/service' }] }));
    const before = patchData();
    const undo = session.history.getState().undoStack.length;
    session.placement.setState({ displayed: new Map([[ROOT_CANVAS_KEY, new Map([['mine', { x: 5, y: 5 }]])]]) });

    for (const id of ['api', 'db']) {
      const r = session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, id, { x: 9, y: 9 });
      expect(r).toEqual({ ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: id } });
    }
    expect(patchData()).toBe(before);
    expect(session.history.getState().undoStack.length).toBe(undo);
  });

  it('a drag of an added node pins only added nodes', () => {
    open(c({
      nodes: [
        { id: 'api', description: 'x' },
        { id: 'a1', add: true, type: 'compute/service' },
        { id: 'a2', add: true, type: 'compute/service' },
      ],
    }));
    session.placement.setState({
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([
        ['api', { x: 1, y: 1 }], ['a1', { x: 2, y: 2 }], ['a2', { x: 3, y: 3 }],
      ])]]),
    });
    const r = session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'a1', { x: 40, y: 50 });
    expect(r.ok).toBe(true);
    expect(entry('a1').position).toMatchObject({ x: 40, y: 50 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 3 });
    expect(entry('api').position).toBeUndefined();
  });
});

describe('positions in the view shown before the base is ready (1A)', () => {
  const fallback = (status: 'loading' | 'failed') =>
    session.base.setState({ status, baseName: 'core', canvases: new Map(), version: 1 });

  beforeEach(() => {
    session.history.getState().clear();
    session.placement.setState({ results: new Map(), displayed: new Map() });
  });

  it('a drag of an entry without add: true is refused and writes nothing', () => {
    for (const status of ['loading', 'failed'] as const) {
      open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'svc', ref: 'svc.yaml' }] }));
      fallback(status);
      const before = patchData();
      for (const id of ['api', 'svc']) {
        expect(session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, id, { x: 500, y: 500 })).toEqual({
          ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: id },
        });
      }
      expect(patchData()).toBe(before);
      expect(session.history.getState().undoStack).toHaveLength(0);
    }
  });

  it('once the base is ready, the base node is drawn where the base puts it', () => {
    open(c({ nodes: [{ id: 'api', description: 'mine' }] }));
    fallback('failed');
    session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'api', { x: 500, y: 500 });
    session.base.setState({ status: 'ready', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]), version: 2 });
    const api = getCombined(session, ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === 'api')!;
    expect(api.position).toEqual({ x: 0, y: 0 });
  });

  it('an entry this project adds still moves, and pins no base entry', () => {
    open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'a1', add: true, type: 'compute/service' }, { id: 'a2', add: true, type: 'compute/service' }] }));
    fallback('failed');
    session.placement.setState({
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([['api', { x: 1, y: 1 }], ['a1', { x: 2, y: 2 }], ['a2', { x: 3, y: 3 }]])]]),
    });
    expect(session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'a1', { x: 40, y: 50 }).ok).toBe(true);
    expect(entry('a1').position).toMatchObject({ x: 40, y: 50 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 3 });
    expect(entry('api').position).toBeUndefined();
  });

  it('Auto Layout writes no position for a base entry', () => {
    open(c({ nodes: [{ id: 'api', description: 'mine' }, { id: 'a1', add: true, type: 'compute/service' }] }));
    fallback('failed');
    applyLayout(session, ROOT_CANVAS_KEY, new Map([['api', { x: 7, y: 7 }], ['a1', { x: 1, y: 2 }]]));
    expect(entry('api').position).toBeUndefined();
    expect(entry('a1').position).toMatchObject({ x: 1, y: 2 });
  });

  it('a project that extends nothing moves every node as before', () => {
    const loaded = { filePath: 'archcanvas/main.yaml', data: c({ nodes: [{ id: 'api', type: 'compute/service' }] }) };
    session.file.setState({
      project: { root: loaded, canvases: new Map([[ROOT_CANVAS_KEY, loaded]]), byFile: new Map([[loaded.filePath, loaded]]), errors: [] } as never,
      dirtyCanvases: new Set(),
    });
    session.base.getState().reset();
    expect(session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'api', { x: 5, y: 6 }).ok).toBe(true);
    expect(entry('api').position).toMatchObject({ x: 5, y: 6 });
  });
});

describe('isBaseOwnedEntry with a combined canvas', () => {
  it('decides by origin, not by add', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'compute/service' }] }));
    const project = session.file.getState().project!;
    const combined = getCombined(session, ROOT_CANVAS_KEY)!;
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
    session.history.getState().clear();
    session.placement.setState({ results: new Map(), displayed: new Map() });
    const before = session.history.getState().undoStack.length;

    // What layoutAddedNodes returns: added nodes only. A stray base id writes nothing.
    applyLayout(session, ROOT_CANVAS_KEY, new Map([['a1', { x: 1, y: 2 }], ['a2', { x: 3, y: 4 }], ['db', { x: 9, y: 9 }]]));

    expect(entry('a1').position).toMatchObject({ x: 1, y: 2 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 4 });
    expect(entry('api').position).toBeUndefined();
    expect(patchData().nodes!.map((n) => n.id)).toEqual(['api', 'a1', 'a2']);
    expect(session.history.getState().undoStack.length).toBe(before + 1);
    session.history.getState().undo();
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
    session.base.setState({ canvases: new Map([[ROOT_CANVAS_KEY, baseCanvas]]), version: 2 });
    session.history.getState().clear();
  }

  const dirty = () => session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY);

  // Whatever a test leaves in the patch must load again as a patch file.
  afterEach(() => {
    const parsed = PatchCanvas.safeParse(patchData());
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
  });
  const shownNode = (id: string) => getCombined(session, ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === id) as Record<string, unknown>;

  it('an edit to a base node then one undo restores the patch exactly and the canvas is clean', () => {
    const before = c({ nodes: [{ id: 'api', description: 'mine', 'x-k': { a: 1 } }] });
    openWith(before);

    expect(session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'api', { displayName: 'Gateway' }).ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'api', description: 'mine', 'x-k': { a: 1 }, displayName: 'Gateway' }]);
    expect(shownNode('api')).toMatchObject({ type: 'compute/service', displayName: 'Gateway' });
    expect(dirty()).toBe(true);

    session.history.getState().undo();
    expect(patchData()).toEqual(before);
    expect(shownNode('api')).not.toHaveProperty('displayName');
    expect(dirty()).toBe(false);

    // An entry the edit created is deleted again by one undo.
    expect(session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'db', { description: 'store' }).ok).toBe(true);
    expect(patchData().nodes).toContainEqual({ id: 'db', description: 'store' });
    session.history.getState().undo();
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
    const depth = session.history.getState().undoStack.length;

    expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'db').ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'db', remove: true }, { id: 'cache', type: 'data/cache', add: true }]);
    expect(patchData().edges).toEqual([]);
    expect(getCombined(session, ROOT_CANVAS_KEY)!.canvas.nodes!.map((n) => n.id)).toEqual(['api', 'cache']);
    expect(session.history.getState().undoStack.length).toBe(depth + 1);

    session.history.getState().undo();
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
    const depth = session.history.getState().undoStack.length;
    const h = session.history.getState();
    h.beginBatch();
    expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'a').ok).toBe(true);
    expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'b').ok).toBe(true);
    h.commitBatch();
    const after = patchData();
    expect(after).toEqual(c({ nodes: [], edges: [] }));
    expect(shownNode('z').contains).toEqual(['api']);
    expect(session.history.getState().undoStack.length).toBe(depth + 1);

    session.history.getState().undo();
    expect(patchData()).toEqual(before);
    session.history.getState().redo();
    expect(patchData()).toEqual(after);
  });

  it('delete two own zones named by acceptsFrom is one undo step, Undo and Redo exact', () => {
    const zbase = c({ nodes: [{ id: 'z', type: 'zone/group', trust: 'low' }] });
    const before = c({
      nodes: [
        { id: 'a', add: true, type: 'zone/group', trust: 'x' },
        { id: 'b', add: true, type: 'zone/group', trust: 'y' },
        { id: 'z', acceptsFrom: { append: ['a', 'b'] } },
        { id: 'w', add: true, type: 'zone/group', trust: 'w', acceptsFrom: ['a', 'b', 'z'] },
      ],
    });
    openWith(before, zbase);
    const depth = session.history.getState().undoStack.length;
    const h = session.history.getState();
    h.beginBatch();
    expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'a').ok).toBe(true);
    expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'b').ok).toBe(true);
    h.commitBatch();
    const after = patchData();
    expect(after).toEqual(c({ nodes: [{ id: 'z', acceptsFrom: [] }, { id: 'w', add: true, type: 'zone/group', trust: 'w', acceptsFrom: ['z'] }] }));
    expect(shownNode('z').acceptsFrom).toEqual([]);
    expect(session.history.getState().undoStack.length).toBe(depth + 1);

    session.history.getState().undo();
    expect(patchData()).toEqual(before);
    session.history.getState().redo();
    expect(patchData()).toEqual(after);
  });

  it('edits route to today\'s ops when the base is not ready', () => {
    const before = c({ nodes: [{ id: 'api', description: 'mine' }] });
    openWith(before);
    session.base.setState({ status: 'loading', canvases: new Map() });

    // Today: an op on an id the patch file does not hold fails, and an entry is edited as is.
    expect(session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'db', { displayName: 'x' })).toEqual({
      ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: 'db' },
    });
    expect(session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'api', { description: undefined }).ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'api', description: undefined }]);
    expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'api').ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'api', remove: true }]);
  });

  describe.each(['failed', 'loading'] as const)('a delete or contains edit while the base is %s', (status) => {
    const notReady = () => session.base.setState({ status, canvases: new Map() });
    const remove = (id: string) => session.graph.getState().removeNode(ROOT_CANVAS_KEY, id);

    it("deleting a base node's entry writes remove: true and the node stays gone when the base loads", () => {
      open(c({ nodes: [{ id: 'api', description: 'mine' }] }));
      notReady();
      expect(remove('api').ok).toBe(true);
      expect(patchData().nodes).toEqual([{ id: 'api', remove: true }]);

      session.base.setState({ status: 'ready', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]) });
      const shown = getCombined(session, ROOT_CANVAS_KEY)!.canvas;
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
      expect(session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'api', { contains: ['db'] })).toEqual({
        ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId: 'api' },
      });
      expect(patchData()).toBe(before);
      expect(session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'api', { contains: { append: ['db'] } }).ok).toBe(true);
    });
  });

  it('addNode, createSubsystem and addEntity refuse a name the combined canvas already shows', () => {
    openWith(c({ entities: [] }), c({ ...withEdges, entities: [{ name: 'User' }] }));
    const depth = session.history.getState().undoStack.length;

    expect(session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'db', type: 'data/database', position: { x: 1, y: 1 } })).toEqual({
      ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'db' },
    });
    expect(session.graph.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'api', type: 'compute/service' })).toEqual({
      ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'api' },
    });
    expect(session.file.getState().getCanvas('api')).toBeUndefined();
    expect(session.graph.getState().addEntity(ROOT_CANVAS_KEY, { name: 'User' })).toEqual({
      ok: false, error: { code: 'DUPLICATE_ENTITY', name: 'User' },
    });
    expect(session.history.getState().undoStack.length).toBe(depth);

    expect(session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'cache', type: 'data/cache' }).ok).toBe(true);
    expect(patchData().nodes).toEqual([{ id: 'cache', type: 'data/cache', add: true }]);
  });

  it('addEdge between two base nodes writes an add: true edge entry', () => {
    openWith(c({}));
    expect(session.graph.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'db' }, to: { node: 'api' } }).ok).toBe(true);
    expect(patchData().edges).toEqual([{ from: { node: 'db' }, to: { node: 'api' }, add: true }]);
    expect(session.graph.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } })).toEqual({
      ok: false, error: { code: 'DUPLICATE_EDGE', from: 'api', to: 'db' },
    });
  });

  it('a subsystem this project adds is a full canvas: its edits go to its data as they are', () => {
    const root = { filePath: 'archcanvas/main.yaml', data: c({ nodes: [{ id: 'extra', ref: 'extra.yaml', add: true }] }) };
    const extra = { filePath: 'archcanvas/extra.yaml', data: c({ nodes: [{ id: 'w', type: 'compute/worker' }] }) };
    session.file.setState({
      project: {
        root,
        canvases: new Map([[ROOT_CANVAS_KEY, root], ['extra', extra]]),
        byFile: new Map([[root.filePath, root], [extra.filePath, extra]]),
        errors: [],
        extends: 'core',
      } as never,
      dirtyCanvases: new Set(),
    });
    session.base.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT_CANVAS_KEY, withEdges]]), version: 3 });

    expect(session.graph.getState().updateNode('extra', 'w', { displayName: 'Worker' }).ok).toBe(true);
    expect(session.file.getState().getCanvas('extra')!.data.nodes).toEqual([{ id: 'w', type: 'compute/worker', displayName: 'Worker' }]);
  });

  it('delete a base edge, then draw it again: the patch is back to its prior state and the edge shows', () => {
    const before = c({ edges: [{ from: { node: 'db' }, to: { node: 'api' }, add: true }] });
    openWith(before);
    expect(session.graph.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } }).ok).toBe(true);
    expect(getCombined(session, ROOT_CANVAS_KEY)!.canvas.edges!.some((e) => e.from.node === 'api' && e.to.node === 'db')).toBe(false);

    expect(session.graph.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } }).ok).toBe(true);
    expect(patchData()).toEqual(before);
    expect(getCombined(session, ROOT_CANVAS_KEY)!.canvas.edges).toContainEqual({ from: { node: 'api' }, to: { node: 'db' }, protocol: 'sql' });
  });

  it('updateEdge, removeEdge, updateEntity and removeEntity on base items write patch entries', () => {
    openWith(c({}), c({ ...withEdges, entities: [{ name: 'User' }] }));
    session.graph.getState().updateEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } }, { label: 'reads' });
    expect(patchData().edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, label: 'reads' }]);
    session.graph.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'db' } });
    expect(patchData().edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, remove: true }]);
    session.graph.getState().updateEntity(ROOT_CANVAS_KEY, 'User', { description: 'd' });
    expect(patchData().entities).toEqual([{ name: 'User', description: 'd' }]);
    session.graph.getState().removeEntity(ROOT_CANVAS_KEY, 'User');
    expect(patchData().entities).toEqual([{ name: 'User', remove: true }]);
  });

  it('updateEdge and removeEdge on one of two base edges that differ by port touch only that edge', () => {
    const p1 = { from: { node: 'api', port: 'p1' }, to: { node: 'db' } };
    const p2 = { from: { node: 'api', port: 'p2' }, to: { node: 'db' } };
    openWith(c({}), c({ ...withEdges, edges: [p1, p2] }));

    expect(session.graph.getState().updateEdge(ROOT_CANVAS_KEY, p2, { label: 'second' }).ok).toBe(true);
    expect(patchData().edges).toEqual([{ ...p2, label: 'second' }]);
    expect(getCombined(session, ROOT_CANVAS_KEY)!.canvas.edges).toEqual([p1, { ...p2, label: 'second' }]);

    expect(session.graph.getState().removeEdge(ROOT_CANVAS_KEY, p2).ok).toBe(true);
    expect(patchData().edges).toEqual([{ ...p2, remove: true }]);
    expect(getCombined(session, ROOT_CANVAS_KEY)!.canvas.edges).toEqual([p1]);
  });
});

describe('deleting own nodes while the base is not ready', () => {
  const zoneBase = c({
    nodes: [
      { id: 'y', type: 'compute/service' },
      { id: 'bz', type: 'zone/trust-zone', contains: ['y'] },
      { id: 'svc', type: 'compute/service' },
    ],
  });
  const patch = () =>
    c({
      nodes: [
        { id: 'mz', add: true, type: 'zone/trust-zone', contains: ['m1'] },
        { id: 'm1', add: true, type: 'compute/service' },
        { id: 'bz', acceptsFrom: { append: ['mz'] } },
        { id: 'svc', contains: { append: ['m1'] } },
      ],
    });
  const loadBase = (status: 'ready' | 'failed') =>
    session.base.setState({
      status,
      baseName: 'core',
      canvases: status === 'ready' ? new Map([[ROOT_CANVAS_KEY, zoneBase]]) : new Map(),
      version: 1,
    });

  /** Deletes the two own nodes, then loads the base and reads the combined canvas. */
  function run(status: 'ready' | 'failed') {
    session.history.getState().clear();
    open(patch());
    loadBase(status);
    for (const id of ['mz', 'm1']) expect(session.graph.getState().removeNode(ROOT_CANVAS_KEY, id).ok).toBe(true);
    const written = patchData() as unknown as { edges?: unknown; nodes: { id: string }[] };
    loadBase('ready');
    const canvas = getCombined(session, ROOT_CANVAS_KEY)!.canvas as unknown as { nodes: Record<string, unknown>[] };
    const node = (id: string) => canvas.nodes.find((n) => n.id === id)!;
    return { written, resolved: { bzAcceptsFrom: node('bz').acceptsFrom, svcContains: node('svc').contains, bzContains: node('bz').contains } };
  }

  it('resolves as it does with the base ready: closed acceptsFrom, still a zone', () => {
    const ready = run('ready');
    const failed = run('failed');
    expect(ready.resolved).toEqual({ bzAcceptsFrom: [], svcContains: [], bzContains: ['y'] });
    expect(failed.resolved).toEqual(ready.resolved);
  });

  it('writes no empty entry and no edges key', () => {
    const { written } = run('failed');
    expect('edges' in written).toBe(false);
    expect(written.nodes.map((n) => n.id)).toEqual(['bz', 'svc']);
    expect(written.nodes).toEqual([
      { id: 'bz', acceptsFrom: { append: [] } },
      { id: 'svc', contains: { append: [] } },
    ]);
  });
});

describe('editJobs on a combined canvas', () => {
  beforeEach(() => {
    session.history.getState().clear();
    session.types.setState({ registry: stackRegistry() });
  });

  it('refuses BASE_NODE_JOBS for a base node, and writeRefusalText says so', () => {
    open(c({ nodes: [{ id: 'mine', add: true, type: 'data/database' }] }));
    const before = patchData();
    const r = session.graph.getState().editJobs(ROOT_CANVAS_KEY, { kind: 'rename', nodeId: 'api', job: 'x', name: 'y' });
    expect(r).toEqual({ ok: false, error: { code: 'BASE_NODE_JOBS', nodeId: 'api' } });
    expect(writeRefusalText(r)).toBe("'api' comes from the base project, so its jobs can't be changed here.");
    expect(patchData()).toBe(before);
    expect(session.history.getState().undoStack.length).toBe(0);
  });

  it('baseJobsRefusal names the first node the base owns, as editJobs would refuse it, and nothing for added nodes', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'data/database' }] }));
    const refused = (nodeId: string) => ({ ok: false, error: { code: 'BASE_NODE_JOBS', nodeId } });
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, ['mine', 'db', 'api'])).toEqual(refused('db'));
    // A base node this project changes is still the base's.
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, ['api'])).toEqual(refused('api'));
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, ['mine'])).toBeUndefined();
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, [])).toBeUndefined();
    expect(session.graph.getState().editJobs(ROOT_CANVAS_KEY, { kind: 'rename', nodeId: 'db', job: 'x', name: 'y' })).toEqual(refused('db'));
  });

  it('baseJobsRefusal before the base is ready: an entry without add: true is the base\'s', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'data/database' }] }));
    session.base.setState({ status: 'loading', baseName: 'core', canvases: new Map(), version: 1 });
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, ['mine', 'api'])).toEqual({ ok: false, error: { code: 'BASE_NODE_JOBS', nodeId: 'api' } });
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, ['mine'])).toBeUndefined();
  });

  it('baseJobsRefusal in a project that extends nothing: every node is its own', () => {
    const loaded = { filePath: 'archcanvas/main.yaml', data: c({ nodes: [{ id: 'api', type: 'compute/service' }] }) };
    session.file.setState({
      project: { root: loaded, canvases: new Map([[ROOT_CANVAS_KEY, loaded]]), byFile: new Map([[loaded.filePath, loaded]]), errors: [] } as never,
      dirtyCanvases: new Set(),
    });
    session.base.getState().reset();
    expect(baseJobsRefusal(session, ROOT_CANVAS_KEY, ['api'])).toBeUndefined();
  });

  it('merges two nodes the project added', () => {
    open(c({
      nodes: [
        { id: 'box', add: true, type: 'data/database' },
        { id: 'pg', add: true, type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'database' }] },
      ],
    }));
    const r = session.graph.getState().editJobs(ROOT_CANVAS_KEY, { kind: 'merge', boxId: 'box', stackId: 'pg', name: 'box' });
    expect(r.ok).toBe(true);
    expect(patchData().nodes!.some((n) => n.id === 'box')).toBe(false);
    expect(session.history.getState().undoStack.length).toBe(1);
  });
});
