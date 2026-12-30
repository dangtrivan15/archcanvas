import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, openInSession } from '../../helpers/session';
import type { Session } from '@/session';
import { stackRegistry } from '../../helpers/stackTypes';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

// Minimal canvas data to seed the InMemoryFileSystem
const seedNodes = [
  { id: 'node-a', type: 'compute/service', displayName: 'Node A' },
  { id: 'node-b', type: 'compute/service', displayName: 'Node B' },
];
const seedEdges = [
  { from: { node: 'node-a' }, to: { node: 'node-b' } },
];
const seedEntities = [
  { name: 'Order', description: 'An order entity' },
];

function makeMainYaml() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas({
    apiVersion: 'archcanvas/v1',
    project: { name: 'GraphStoreTest' },
    nodes: seedNodes,
    edges: seedEdges,
    entities: seedEntities,
  } as any);
}

async function setupStores() {
  const fs = await openInSession(session, { 'archcanvas/main.yaml': makeMainYaml() });
  await session.types.getState().initialize();

  return fs;
}

describe('graphStore', () => {
  beforeEach(async () => {
    await setupStores();
  });

  it('edits on a read-only canvas return CANVAS_READ_ONLY and change nothing', () => {
    const issue = { code: 'file-unparseable' as const, severity: 'error' as const, file: 'x', message: 'bad' };
    session.diskSync.setState({ readOnly: new Map([[ROOT_CANVAS_KEY, issue]]) });
    try {
      const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
      const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });
      expect(result).toEqual({ ok: false, error: { code: 'CANVAS_READ_ONLY', canvasId: ROOT_CANVAS_KEY } });
      expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(before);
    } finally {
      session.diskSync.getState().reset();
    }
  });

  // --- CANVAS_NOT_FOUND guard ---

  it('returns CANVAS_NOT_FOUND for an unknown canvasId', () => {
    const result = session.graph.getState().addNode('nonexistent', {
      id: 'new-node',
      type: 'compute/service',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('CANVAS_NOT_FOUND');
    }
  });

  it('CANVAS_NOT_FOUND guard works for all methods', () => {
    const id = 'does-not-exist';
    const gs = session.graph.getState();
    const checks = [
      gs.addNode(id, { id: 'x', type: 'compute/service' }),
      gs.removeNode(id, 'x'),
      gs.updateNode(id, 'x', { displayName: 'Y' }),
      gs.updateNodePosition(id, 'x', { x: 0, y: 0 }),
      gs.addEdge(id, { from: { node: 'a' }, to: { node: 'b' } }),
      gs.removeEdge(id, { from: { node: 'a' }, to: { node: 'b' } }),
      gs.updateEdge(id, { from: { node: 'a' }, to: { node: 'b' } }, { label: 'lbl' }),
      gs.addEntity(id, { name: 'Foo' }),
      gs.removeEntity(id, 'Foo'),
      gs.updateEntity(id, 'Foo', { description: 'desc' }),
    ];
    for (const result of checks) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CANVAS_NOT_FOUND');
      }
    }
  });

  // --- addNode ---

  it('addNode writes the new node back to fileStore', () => {
    const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, {
      id: 'new-svc',
      type: 'compute/service',
      displayName: 'New Service',
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).toContain('new-svc');
  });

  it('addNode marks the canvas as dirty', () => {
    session.graph.getState().addNode(ROOT_CANVAS_KEY, {
      id: 'another-svc',
      type: 'compute/service',
    });

    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('addNode returns engine error (DUPLICATE_NODE_ID) without modifying fileStore', () => {
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes?.length ?? 0;

    const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, {
      id: 'node-a', // already exists
      type: 'compute/service',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('DUPLICATE_NODE_ID');
    }

    const after = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes?.length ?? 0;
    expect(after).toBe(before);
  });

  it('addNode result includes patches and inversePatches', () => {
    const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, {
      id: 'patch-test',
      type: 'compute/service',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.patches.length).toBeGreaterThan(0);
      expect(result.inversePatches.length).toBeGreaterThan(0);
    }
  });

  // --- removeNode ---

  it('removeNode removes the node and connected edges from fileStore', () => {
    // node-a → node-b edge exists in seed; removing node-a should drop the edge
    const result = session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'node-a');

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');

    const edges = canvas.data.edges ?? [];
    const hasEdgeFromA = edges.some((e) => e.from.node === 'node-a' || e.to.node === 'node-a');
    expect(hasEdgeFromA).toBe(false);
  });

  it('removeNode marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() }); // reset
    session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'node-b');
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('removeNode returns NODE_NOT_FOUND without modifying fileStore', () => {
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes?.length ?? 0;

    const result = session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'ghost-node');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('NODE_NOT_FOUND');
    }

    const after = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes?.length ?? 0;
    expect(after).toBe(before);
  });

  // --- updateNode ---

  it('updateNode updates the display name in fileStore', () => {
    const result = session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'node-a', {
      displayName: 'Updated A',
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const node = (canvas.data.nodes ?? []).find((n) => n.id === 'node-a');
    expect(node).toBeDefined();
    if (node && !('ref' in node)) {
      expect(node.displayName).toBe('Updated A');
    }
  });

  it('updateNode marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'node-a', { displayName: 'Dirty' });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('updateNode returns NODE_NOT_FOUND without modifying fileStore', () => {
    const result = session.graph.getState().updateNode(ROOT_CANVAS_KEY, 'ghost', {
      displayName: 'X',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('NODE_NOT_FOUND');
    }
  });

  // --- updateNodePosition ---

  it('updateNodePosition updates the position in fileStore', () => {
    const result = session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'node-a', {
      x: 42,
      y: 99,
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const node = (canvas.data.nodes ?? []).find((n) => n.id === 'node-a');
    expect(node?.position).toEqual({ x: 42, y: 99 });
  });

  it('updateNodePosition marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'node-b', { x: 1, y: 2 });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  // --- addEdge ---

  it('addEdge writes the edge to fileStore', () => {
    // First add a third node so we have an available pair
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'node-c', type: 'compute/service' });

    const result = session.graph.getState().addEdge(ROOT_CANVAS_KEY, {
      from: { node: 'node-b' },
      to: { node: 'node-c' },
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edge = (canvas.data.edges ?? []).find(
      (e) => e.from.node === 'node-b' && e.to.node === 'node-c',
    );
    expect(edge).toBeDefined();
  });

  it('addEdge marks canvas dirty', () => {
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'node-d', type: 'compute/service' });
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().addEdge(ROOT_CANVAS_KEY, {
      from: { node: 'node-a' },
      to: { node: 'node-d' },
    });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('addEdge returns DUPLICATE_EDGE without modifying fileStore', () => {
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges?.length ?? 0;

    const result = session.graph.getState().addEdge(ROOT_CANVAS_KEY, {
      from: { node: 'node-a' },
      to: { node: 'node-b' },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('DUPLICATE_EDGE');
    }

    const after = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges?.length ?? 0;
    expect(after).toBe(before);
  });

  // --- removeEdge ---

  it('removeEdge removes the edge from fileStore', () => {
    const result = session.graph.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'node-a' }, to: { node: 'node-b' } });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edges = canvas.data.edges ?? [];
    const still = edges.find((e) => e.from.node === 'node-a' && e.to.node === 'node-b');
    expect(still).toBeUndefined();
  });

  it('removeEdge marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'node-a' }, to: { node: 'node-b' } });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('removeEdge returns EDGE_NOT_FOUND without modifying fileStore', () => {
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges?.length ?? 0;

    const result = session.graph.getState().removeEdge(ROOT_CANVAS_KEY, { from: { node: 'ghost-a' }, to: { node: 'ghost-b' } });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('EDGE_NOT_FOUND');
    }

    const after = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges?.length ?? 0;
    expect(after).toBe(before);
  });

  // --- updateEdge ---

  it('updateEdge updates the edge label in fileStore', () => {
    const result = session.graph.getState().updateEdge(ROOT_CANVAS_KEY, { from: { node: 'node-a' }, to: { node: 'node-b' } }, {
      label: 'REST',
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edge = (canvas.data.edges ?? []).find(
      (e) => e.from.node === 'node-a' && e.to.node === 'node-b',
    );
    expect(edge?.label).toBe('REST');
  });

  it('updateEdge marks canvas as dirty', () => {
    session.graph.getState().updateEdge(ROOT_CANVAS_KEY, { from: { node: 'node-a' }, to: { node: 'node-b' } }, {
      label: 'gRPC',
    });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  // --- addEntity ---

  it('addEntity writes the entity to fileStore', () => {
    const result = session.graph.getState().addEntity(ROOT_CANVAS_KEY, {
      name: 'Payment',
      description: 'Payment entity',
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const entity = (canvas.data.entities ?? []).find((e) => e.name === 'Payment');
    expect(entity).toBeDefined();
  });

  it('addEntity marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().addEntity(ROOT_CANVAS_KEY, { name: 'Invoice' });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('addEntity returns DUPLICATE_ENTITY without modifying fileStore', () => {
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.entities?.length ?? 0;

    const result = session.graph.getState().addEntity(ROOT_CANVAS_KEY, {
      name: 'Order', // already in seed
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('DUPLICATE_ENTITY');
    }

    const after = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.entities?.length ?? 0;
    expect(after).toBe(before);
  });

  // --- removeEntity ---

  it('removeEntity removes the entity from fileStore', () => {
    const result = session.graph.getState().removeEntity(ROOT_CANVAS_KEY, 'Order');

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const entity = (canvas.data.entities ?? []).find((e) => e.name === 'Order');
    expect(entity).toBeUndefined();
  });

  it('removeEntity marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().removeEntity(ROOT_CANVAS_KEY, 'Order');
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('removeEntity returns ENTITY_NOT_FOUND without modifying fileStore', () => {
    const result = session.graph.getState().removeEntity(ROOT_CANVAS_KEY, 'Ghost');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ENTITY_NOT_FOUND');
    }
  });

  // --- updateEntity ---

  it('updateEntity updates the description in fileStore', () => {
    const result = session.graph.getState().updateEntity(ROOT_CANVAS_KEY, 'Order', {
      description: 'Updated order description',
    });

    expect(result.ok).toBe(true);

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const entity = (canvas.data.entities ?? []).find((e) => e.name === 'Order');
    expect(entity?.description).toBe('Updated order description');
  });

  it('updateEntity marks canvas dirty', () => {
    session.file.setState({ dirtyCanvases: new Set() });
    session.graph.getState().updateEntity(ROOT_CANVAS_KEY, 'Order', { description: 'x' });
    expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('updateEntity returns ENTITY_NOT_FOUND without modifying fileStore', () => {
    const result = session.graph.getState().updateEntity(ROOT_CANVAS_KEY, 'Ghost', {
      description: 'x',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ENTITY_NOT_FOUND');
    }
  });
});

// ---------------------------------------------------------------------------
// Pinning auto-placed nodes
// ---------------------------------------------------------------------------

describe('graphStore pinning of auto-placed nodes', () => {
  const id = ROOT_CANVAS_KEY;
  const shown = () =>
    new Map([[id, new Map([['b', { x: 10, y: 20 }], ['c', { x: 30, y: 40 }]])]]);
  const nodeOf = (nid: string) =>
    session.file.getState().getCanvas(id)!.data.nodes!.find((n) => n.id === nid)!;

  beforeEach(async () => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    session.history.getState().clear();
    session.diskSync.setState({ readOnly: new Map() });
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': serializeCanvas({
        apiVersion: 'archcanvas/v1',
        project: { name: 'Pins' },
        nodes: [
          { id: 'a', type: 'compute/service' },
          { id: 'b', type: 'compute/service' },
          { id: 'c', type: 'compute/service' },
        ],
      } as any),
    });
    await session.file.getState().openProject(memorySource(fs));
    await session.types.getState().initialize();
    session.placement.setState({ results: new Map(), displayed: shown() });
  });

  it('updateNodePosition pins every displayed node in the same undo step', () => {
    const before = session.history.getState().undoStack.length;
    session.graph.getState().updateNodePosition(id, 'a', { x: 1, y: 2 });
    expect(nodeOf('a').position).toMatchObject({ x: 1, y: 2 });
    expect(nodeOf('b').position).toEqual({ x: 10, y: 20 });
    expect(nodeOf('c').position).toEqual({ x: 30, y: 40 });
    expect(session.history.getState().undoStack.length).toBe(before + 1);
    session.history.getState().undo();
    for (const n of ['a', 'b', 'c']) expect(nodeOf(n).position).toBeUndefined();
  });

  it('undo of a pin returns the canvas to clean when it was clean before', () => {
    expect(session.file.getState().isDirty()).toBe(false);
    session.graph.getState().updateNodePosition(id, 'a', { x: 1, y: 2 });
    expect(session.file.getState().isDirty()).toBe(true);
    session.history.getState().undo();
    expect(session.file.getState().isDirty()).toBe(false);
  });

  it('addNode with a position pins; addNode without one does not', () => {
    session.graph.getState().addNode(id, { id: 'd', type: 'compute/service' });
    expect(nodeOf('b').position).toBeUndefined();
    session.graph.getState().addNode(id, { id: 'e', type: 'compute/service', position: { x: 7, y: 8 } });
    expect(nodeOf('b').position).toEqual({ x: 10, y: 20 });
    expect(nodeOf('c').position).toEqual({ x: 30, y: 40 });
    expect(nodeOf('e').position).toMatchObject({ x: 7, y: 8 });
  });

  it('paste on an auto-placed canvas is one undo step including the pins', async () => {
    session.clipboard.getState().setPayload({
      nodes: [{ id: 'p', type: 'compute/service', position: { x: 3, y: 4 } }],
      edges: [],
    } as any);
    const before = session.history.getState().undoStack.length;
    await session.canvas.getState().pasteFromClipboard(id);
    expect(session.history.getState().undoStack.length).toBe(before + 1);
    expect(nodeOf('b').position).toEqual({ x: 10, y: 20 });
    session.history.getState().undo();
    expect(nodeOf('b').position).toBeUndefined();
    expect(session.file.getState().getCanvas(id)!.data.nodes!.some((n) => n.id !== 'a' && n.id !== 'b' && n.id !== 'c')).toBe(false);
  });

  it('a read-only canvas refuses the op and writes no pins', () => {
    const issue = { code: 'file-unparseable' as const, severity: 'error' as const, file: 'x', message: 'bad' };
    session.diskSync.setState({ readOnly: new Map([[id, issue]]) });
    const r = session.graph.getState().updateNodePosition(id, 'a', { x: 1, y: 2 });
    expect(r.ok).toBe(false);
    for (const n of ['a', 'b', 'c']) expect(nodeOf(n).position).toBeUndefined();
    expect(session.history.getState().undoStack.length).toBe(0);
  });

  it('a node still waiting (not in displayed) stays without a position after a drag', () => {
    session.placement.setState({
      displayed: new Map([[id, new Map([['b', { x: 10, y: 20 }]])]]),
    });
    session.graph.getState().updateNodePosition(id, 'a', { x: 1, y: 2 });
    expect(nodeOf('b').position).toEqual({ x: 10, y: 20 });
    expect(nodeOf('c').position).toBeUndefined();
  });
});

describe('graphStore.editJobs', () => {
  it('merges a box into a stack as one undo step', async () => {
    await openInSession(session, {
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Jobs' },
        nodes: [
          { id: 'box', type: 'data/database', displayName: 'Box' },
          { id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'database' }] },
        ],
        edges: [],
      },
    });
    session.types.setState({ registry: stackRegistry() });
    const before = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    const undos = session.history.getState().undoStack.length;

    const r = session.graph.getState().editJobs(ROOT_CANVAS_KEY, { kind: 'merge', boxId: 'box', stackId: 'pg', name: 'box' });
    expect(r.ok).toBe(true);
    const after = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    expect(after.nodes!.some((n) => n.id === 'box')).toBe(false);
    expect(session.history.getState().undoStack.length).toBe(undos + 1);

    session.history.getState().undo();
    expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data).toEqual(before);
  });

  it('one undo of a merge brings back the box, its arrows and its zone membership', async () => {
    await openInSession(session, {
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Jobs' },
        nodes: [
          { id: 'svc', type: 'compute/service' },
          { id: 'box', type: 'data/database', displayName: 'Box' },
          { id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'database' }] },
          { id: 'vpc', type: 'zone/network', contains: ['box', 'pg'] },
        ],
        edges: [
          { from: { node: 'svc' }, to: { node: 'box' } },
          { from: { node: 'box' }, to: { node: 'pg' } },
        ],
      },
    });
    session.types.setState({ registry: stackRegistry() });
    const data = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    const before = data();

    expect(session.graph.getState().editJobs(ROOT_CANVAS_KEY, { kind: 'merge', boxId: 'box', stackId: 'pg', name: 'box' }).ok).toBe(true);
    // The merge did change all three: the box, its arrows, and the zone that listed it.
    expect(data().nodes!.map((n) => n.id)).toEqual(['svc', 'pg', 'vpc']);
    expect(data().edges).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'box' } }]);
    expect((data().nodes!.find((n) => n.id === 'vpc') as { contains?: string[] }).contains).toEqual(['pg']);

    session.history.getState().undo();
    expect(data()).toEqual(before);
    expect(session.history.getState().undoStack).toHaveLength(0);
  });
});
