import { describe, it, expect } from 'vitest';
import { enablePatches, applyPatches } from 'immer';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { Node } from '@/types';
import {
  addNode,
  removeNode,
  updateNode,
  updateNodePosition,
  addEdge,
  removeEdge,
  updateEdge,
  addEntity,
  removeEntity,
  updateEntity,
} from '@/core/graph/engine';
import {
  makeCanvas,
  makeNode,
  makeRefNode,
  makeEdge,
  makeEntity,
  serviceNodeDef,
  registryWith,
} from './helpers';
import { stackRegistry } from '../../helpers/stackTypes';

enablePatches();

// =====================================================================
// Node Operations
// =====================================================================

describe('addNode', () => {
  it('adds an inline node successfully', () => {
    const canvas = makeCanvas();
    const node = makeNode({ id: 'svc-1' });
    const result = addNode(canvas, node);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes).toHaveLength(1);
    expect(result.data.nodes![0]).toEqual(node);
    expect(result.warnings).toEqual([]);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('collects warnings when registry is provided and node has issues', () => {
    const canvas = makeCanvas();
    const registry = registryWith(['compute/service', serviceNodeDef]);
    // Missing required arg 'runtime'
    const node = makeNode({ id: 'svc-1', args: {} });
    const result = addNode(canvas, node, registry);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes).toHaveLength(1);
    expect(result.warnings).toContainEqual({
      code: 'INVALID_ARG',
      nodeId: 'svc-1',
      arg: 'runtime',
      reason: 'required argument missing',
    });
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('adds a ref node without validation', () => {
    const canvas = makeCanvas();
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeRefNode({ id: 'ref-1' });
    const result = addNode(canvas, node, registry);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes).toHaveLength(1);
    expect(result.warnings).toEqual([]);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns DUPLICATE_NODE_ID error for duplicate id', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'svc-1' })] });
    const node = makeNode({ id: 'svc-1' });
    const result = addNode(canvas, node);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'DUPLICATE_NODE_ID', nodeId: 'svc-1' });
  });

  it('initializes nodes array when canvas has none', () => {
    const canvas = makeCanvas({ nodes: undefined });
    const node = makeNode({ id: 'svc-1' });
    const result = addNode(canvas, node);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes).toHaveLength(1);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });
});

describe('removeNode', () => {
  it('removes a node successfully', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })] });
    const result = removeNode(canvas, 'a');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes).toHaveLength(1);
    expect(result.data.nodes![0].id).toBe('b');
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('cascade removes edges referencing the node', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' }), makeNode({ id: 'c' })],
      edges: [
        makeEdge({ from: { node: 'a' }, to: { node: 'b' } }),
        makeEdge({ from: { node: 'b' }, to: { node: 'c' } }),
        makeEdge({ from: { node: 'a' }, to: { node: 'c' } }),
      ],
    });

    const result = removeNode(canvas, 'a');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Only b→c should survive
    expect(result.data.edges).toHaveLength(1);
    expect(result.data.edges![0].from.node).toBe('b');
    expect(result.data.edges![0].to.node).toBe('c');
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns NODE_NOT_FOUND for non-existent node', () => {
    const canvas = makeCanvas();
    const result = removeNode(canvas, 'nonexistent');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'NODE_NOT_FOUND', nodeId: 'nonexistent' });
  });
});

describe('removeNode on a canvas that is not a patch file', () => {
  it('removing a zone leaves an unknown default key untouched', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })] });
    (canvas as { default?: string }).default = 'a';
    const result = removeNode(canvas, 'a');
    if (!result.ok) throw new Error('expected ok');
    expect((result.data as { default?: string }).default).toBe('a');
  });
});

describe('removeNode on a patch file edited without its base', () => {
  it('removing a zone leaves an unknown default key untouched; an emptied append list stays, no edges key', () => {
    const canvas = {
      default: 'a',
      nodes: [
        { id: 'a', add: true, type: 'compute/service' },
        { id: 'z', acceptsFrom: { append: ['a'] }, contains: [] },
      ],
    } as never;
    const result = removeNode(canvas, 'a', { patchFile: true });
    if (!result.ok) throw new Error('expected ok');
    expect(result.data).toEqual({ default: 'a', nodes: [{ id: 'z', acceptsFrom: { append: [] }, contains: [] }] });
  });
});

describe('updateNode', () => {
  it('updates inline node fields', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' })] });
    const result = updateNode(canvas, 'a', {
      displayName: 'My Service',
      description: 'Updated desc',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const node = result.data.nodes![0] as { displayName?: string; description?: string };
    expect(node.displayName).toBe('My Service');
    expect(node.description).toBe('Updated desc');
    expect(result.warnings).toEqual([]);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('collects warnings when updating args with registry', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a', args: { runtime: 'node' } })],
    });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    // Update args to have invalid enum value
    const result = updateNode(canvas, 'a', { args: { runtime: 'python' } }, registry);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toContainEqual({
      code: 'INVALID_ARG',
      nodeId: 'a',
      arg: 'runtime',
      reason: 'invalid enum value, expected one of [node, go, rust]',
    });
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns INVALID_REF_NODE_UPDATE for ref nodes', () => {
    const canvas = makeCanvas({ nodes: [makeRefNode({ id: 'ref-1' })] });
    const result = updateNode(canvas, 'ref-1', { displayName: 'nope' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'INVALID_REF_NODE_UPDATE' });
  });

  it('returns NODE_NOT_FOUND for non-existent node', () => {
    const canvas = makeCanvas();
    const result = updateNode(canvas, 'nonexistent', { displayName: 'x' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'NODE_NOT_FOUND', nodeId: 'nonexistent' });
  });
});

describe('updateNodePosition', () => {
  it('updates position on inline node', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' })] });
    const position = { x: 100, y: 200 };
    const result = updateNodePosition(canvas, 'a', position);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes![0].position).toEqual(position);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('updates position on ref node', () => {
    const canvas = makeCanvas({ nodes: [makeRefNode({ id: 'ref-1' })] });
    const position = { x: 50, y: 75, width: 200, height: 100 };
    const result = updateNodePosition(canvas, 'ref-1', position);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.nodes![0].position).toEqual(position);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns NODE_NOT_FOUND for non-existent node', () => {
    const canvas = makeCanvas();
    const result = updateNodePosition(canvas, 'nonexistent', { x: 0, y: 0 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'NODE_NOT_FOUND', nodeId: 'nonexistent' });
  });
});

// =====================================================================
// Edge Operations
// =====================================================================

describe('addEdge', () => {
  it('adds an edge successfully', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'b' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.edges).toHaveLength(1);
    expect(result.warnings).toEqual([]);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('collects warnings when registry is provided', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    // Use inbound port in from position — should warn
    const edge = makeEdge({
      from: { node: 'a', port: 'http-in' },
      to: { node: 'b' },
    });
    const result = addEdge(canvas, edge, registry);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings).toContainEqual({
      code: 'INVALID_PORT_DIRECTION',
      nodeId: 'a',
      port: 'http-in',
      expected: 'outbound',
    });
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns EDGE_ENDPOINT_NOT_FOUND for missing from node', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'b' })] });
    const edge = makeEdge({ from: { node: 'missing' }, to: { node: 'b' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({
      code: 'EDGE_ENDPOINT_NOT_FOUND',
      endpoint: 'missing',
      side: 'from',
    });
  });

  it('returns EDGE_ENDPOINT_NOT_FOUND for missing to node', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' })] });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'missing' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({
      code: 'EDGE_ENDPOINT_NOT_FOUND',
      endpoint: 'missing',
      side: 'to',
    });
  });

  it('returns SELF_LOOP for self-referencing edge', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' })] });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'a' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'SELF_LOOP', nodeId: 'a' });
  });

  it('returns DUPLICATE_EDGE for duplicate from+to pair', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'b' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'DUPLICATE_EDGE', from: 'a', to: 'b' });
  });

  it('allows edge with @<ref-node-id>/<node-id> when ref-node exists (to side)', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeRefNode({ id: 'db-postgres', ref: 'db-postgres.yaml' })],
    });
    const edge = makeEdge({
      from: { node: 'a' },
      to: { node: '@db-postgres/table-users' },
    });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.edges).toHaveLength(1);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('allows edge with @<ref-node-id>/<node-id> when ref-node exists (from side)', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'b' }), makeRefNode({ id: 'api-gateway', ref: 'api-gateway.yaml' })],
    });
    const edge = makeEdge({
      from: { node: '@api-gateway/handler' },
      to: { node: 'b' },
    });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.edges).toHaveLength(1);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('initializes edges array when canvas has none', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      edges: undefined,
    });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'b' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.edges).toHaveLength(1);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });
});

describe('removeEdge', () => {
  it('removes an edge successfully', () => {
    const canvas = makeCanvas({
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    const result = removeEdge(canvas, { from: { node: 'a' }, to: { node: 'b' } });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.edges).toHaveLength(0);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns EDGE_NOT_FOUND for non-existent edge', () => {
    const canvas = makeCanvas();
    const result = removeEdge(canvas, { from: { node: 'x' }, to: { node: 'y' } });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'EDGE_NOT_FOUND', from: 'x', to: 'y' });
  });
});

describe('updateEdge', () => {
  it('updates edge fields', () => {
    const canvas = makeCanvas({
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    const result = updateEdge(canvas, { from: { node: 'a' }, to: { node: 'b' } }, {
      protocol: 'gRPC',
      label: 'orders stream',
      entities: ['Order'],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const edge = result.data.edges![0];
    expect(edge.protocol).toBe('gRPC');
    expect(edge.label).toBe('orders stream');
    expect(edge.entities).toEqual(['Order']);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns EDGE_NOT_FOUND for non-existent edge', () => {
    const canvas = makeCanvas();
    const result = updateEdge(canvas, { from: { node: 'x' }, to: { node: 'y' } }, { label: 'test' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'EDGE_NOT_FOUND', from: 'x', to: 'y' });
  });
});

describe('two edges between the same nodes that differ by port', () => {
  const p1 = makeEdge({ from: { node: 'a', port: 'p1' }, to: { node: 'b' } });
  const p2 = makeEdge({ from: { node: 'a', port: 'p2' }, to: { node: 'b' } });
  const twoEdges = () => makeCanvas({ nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })], edges: [p1, p2] });

  it('updateEdge with the second edge changes only that edge', () => {
    const result = updateEdge(twoEdges(), { from: { node: 'a', port: 'p2' }, to: { node: 'b' } }, { label: 'second' });
    if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
    expect(result.data.edges).toEqual([p1, { ...p2, label: 'second' }]);
  });

  it('removeEdge with the second edge removes only that edge', () => {
    const result = removeEdge(twoEdges(), { from: { node: 'a', port: 'p2' }, to: { node: 'b' } });
    if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
    expect(result.data.edges).toEqual([p1]);
  });

  it('a portless ref does not name an edge with a port', () => {
    const ref = { from: { node: 'a' }, to: { node: 'b' } };
    expect(removeEdge(twoEdges(), ref)).toEqual({ ok: false, error: { code: 'EDGE_NOT_FOUND', from: 'a', to: 'b' } });
    expect(updateEdge(twoEdges(), ref, { label: 'x' })).toEqual({ ok: false, error: { code: 'EDGE_NOT_FOUND', from: 'a', to: 'b' } });
  });

  it('addEdge of a→b#p2 when a→b#p1 exists succeeds', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })], edges: [p1] });
    const result = addEdge(canvas, p2);
    if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
    expect(result.data.edges).toEqual([p1, p2]);
  });

  it('an exact duplicate is still DUPLICATE_EDGE: same ports, or both portless', () => {
    expect(addEdge(twoEdges(), makeEdge({ from: { node: 'a', port: 'p2' }, to: { node: 'b' } }))).toEqual({
      ok: false, error: { code: 'DUPLICATE_EDGE', from: 'a', to: 'b' },
    });
    const portless = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    expect(addEdge(portless, makeEdge({ from: { node: 'a' }, to: { node: 'b' } }))).toEqual({
      ok: false, error: { code: 'DUPLICATE_EDGE', from: 'a', to: 'b' },
    });
  });
});

// =====================================================================
// Entity Operations
// =====================================================================

describe('addEntity', () => {
  it('adds an entity successfully', () => {
    const canvas = makeCanvas();
    const entity = makeEntity({ name: 'Order' });
    const result = addEntity(canvas, entity);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.entities).toHaveLength(1);
    expect(result.data.entities![0]).toEqual(entity);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns DUPLICATE_ENTITY for duplicate name', () => {
    const canvas = makeCanvas({ entities: [makeEntity({ name: 'Order' })] });
    const result = addEntity(canvas, makeEntity({ name: 'Order' }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'DUPLICATE_ENTITY', name: 'Order' });
  });

  it('initializes entities array when canvas has none', () => {
    const canvas = makeCanvas({ entities: undefined });
    const result = addEntity(canvas, makeEntity({ name: 'Order' }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.entities).toHaveLength(1);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });
});

describe('removeEntity', () => {
  it('removes an entity successfully', () => {
    const canvas = makeCanvas({ entities: [makeEntity({ name: 'Order' })] });
    const result = removeEntity(canvas, 'Order');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.entities).toHaveLength(0);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns ENTITY_NOT_FOUND for non-existent entity', () => {
    const canvas = makeCanvas();
    const result = removeEntity(canvas, 'Nonexistent');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'ENTITY_NOT_FOUND', name: 'Nonexistent' });
  });

  it('returns ENTITY_IN_USE when a patch edge references it through { append }', () => {
    const canvas = makeCanvas({
      entities: [makeEntity({ name: 'Order' })],
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' }, entities: { append: ['Order'] } as never })],
    });
    const result = removeEntity(canvas, 'Order');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ENTITY_IN_USE');
  });

  it('returns ENTITY_IN_USE when edges reference the entity', () => {
    const canvas = makeCanvas({
      entities: [makeEntity({ name: 'Order' })],
      edges: [
        makeEdge({ from: { node: 'a' }, to: { node: 'b' }, entities: ['Order'] }),
        makeEdge({ from: { node: 'c' }, to: { node: 'd' }, entities: ['Order', 'User'] }),
      ],
    });
    const result = removeEntity(canvas, 'Order');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ENTITY_IN_USE');
    if (result.error.code !== 'ENTITY_IN_USE') return;
    expect(result.error.name).toBe('Order');
    expect(result.error.referencedBy).toEqual([
      { from: 'a', to: 'b' },
      { from: 'c', to: 'd' },
    ]);
  });
});

describe('updateEntity', () => {
  it('updates entity fields', () => {
    const canvas = makeCanvas({ entities: [makeEntity({ name: 'Order' })] });
    const result = updateEntity(canvas, 'Order', {
      description: 'An order entity',
      codeRefs: ['src/models/order.ts'],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const entity = result.data.entities![0];
    expect(entity.description).toBe('An order entity');
    expect(entity.codeRefs).toEqual(['src/models/order.ts']);
    expect(result.patches).toBeInstanceOf(Array);
    expect(result.inversePatches).toBeInstanceOf(Array);
    expect(result.patches.length).toBeGreaterThan(0);
  });

  it('returns ENTITY_NOT_FOUND for non-existent entity', () => {
    const canvas = makeCanvas();
    const result = updateEntity(canvas, 'Nonexistent', { description: 'x' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ code: 'ENTITY_NOT_FOUND', name: 'Nonexistent' });
  });
});

// =====================================================================
// Patch Round-Trip Tests
// =====================================================================

describe('patch round-trips', () => {
  it('applying inversePatches to addNode result restores original canvas', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'existing' })] });
    const node = makeNode({ id: 'new-node' });
    const result = addNode(canvas, node);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const restored = applyPatches(result.data, result.inversePatches);
    expect(restored.nodes).toHaveLength(canvas.nodes!.length);
    expect(restored.nodes!.map((n) => n.id)).toEqual(canvas.nodes!.map((n) => n.id));
  });

  it('applying inversePatches to addEdge result restores original canvas', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      edges: [],
    });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'b' } });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const restored = applyPatches(result.data, result.inversePatches);
    expect(restored.edges).toHaveLength(0);
  });

  it('applying inversePatches to addEntity result restores original canvas', () => {
    const canvas = makeCanvas({ entities: [makeEntity({ name: 'Existing' })] });
    const entity = makeEntity({ name: 'NewEntity' });
    const result = addEntity(canvas, entity);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const restored = applyPatches(result.data, result.inversePatches);
    expect(restored.entities).toHaveLength(1);
    expect(restored.entities![0].name).toBe('Existing');
  });
});

// =====================================================================
// Immer Immutability
// =====================================================================

describe('immutability', () => {
  it('does not mutate the original canvas on addNode', () => {
    const canvas = makeCanvas();
    const original = { ...canvas, nodes: [...(canvas.nodes ?? [])] };
    const result = addNode(canvas, makeNode({ id: 'new' }));

    expect(result.ok).toBe(true);
    expect(canvas.nodes).toEqual(original.nodes);
  });

  it('returns a new reference from addNode', () => {
    const canvas = makeCanvas();
    const result = addNode(canvas, makeNode({ id: 'new' }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).not.toBe(canvas);
  });

  it('does not mutate the original canvas on removeNode', () => {
    const node = makeNode({ id: 'a' });
    const canvas = makeCanvas({ nodes: [node] });
    const nodesBefore = canvas.nodes!.length;
    removeNode(canvas, 'a');

    expect(canvas.nodes).toHaveLength(nodesBefore);
  });

  it('does not mutate the original canvas on addEdge', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    const edgesBefore = (canvas.edges ?? []).length;
    addEdge(canvas, makeEdge({ from: { node: 'a' }, to: { node: 'b' } }));

    expect(canvas.edges ?? []).toHaveLength(edgesBefore);
  });

  it('does not mutate the original canvas on addEntity', () => {
    const canvas = makeCanvas();
    const entitiesBefore = (canvas.entities ?? []).length;
    addEntity(canvas, makeEntity({ name: 'New' }));

    expect(canvas.entities ?? []).toHaveLength(entitiesBefore);
  });

  it('returned canvas is a new reference from updateNode', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' })] });
    const result = updateNode(canvas, 'a', { displayName: 'Updated' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).not.toBe(canvas);
  });

  it('returned canvas is a new reference from updateEdge', () => {
    const canvas = makeCanvas({
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    const result = updateEdge(canvas, { from: { node: 'a' }, to: { node: 'b' } }, { label: 'x' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).not.toBe(canvas);
  });
});

// =====================================================================
// Cross-Scope @ Syntax
// =====================================================================

describe('cross-scope @ syntax', () => {
  it('allows edge with @<ref-node-id>/<node-id> when ref-node exists', () => {
    const canvas = makeCanvas({
      nodes: [
        makeRefNode({ id: 'svc-api', ref: 'svc-api.yaml' }),
        makeNode({ id: 'db', type: 'data/database' }),
      ],
    });
    const edge = makeEdge({ from: { node: '@svc-api/handler' }, to: { node: 'db' } });
    const result = addEdge(canvas, edge);
    expect(result.ok).toBe(true);
  });

  it('rejects edge with @<nonexistent>/<node-id>', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'db', type: 'data/database' })],
    });
    const edge = makeEdge({ from: { node: '@nonexistent/handler' }, to: { node: 'db' } });
    const result = addEdge(canvas, edge);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CROSS_SCOPE_REF_NOT_FOUND');
  });

  it('rejects edge with @ but missing /nodeId', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'db', type: 'data/database' })],
    });
    const edge = makeEdge({ from: { node: '@badref' }, to: { node: 'db' } });
    const result = addEdge(canvas, edge);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('INVALID_CROSS_SCOPE_REF');
  });

  it('removeNode cascades edges with @<removed-node-id>/*', () => {
    const canvas = makeCanvas({
      nodes: [
        makeRefNode({ id: 'svc-api', ref: 'svc-api.yaml' }),
        makeNode({ id: 'db', type: 'data/database' }),
      ],
      edges: [
        makeEdge({ from: { node: '@svc-api/handler' }, to: { node: 'db' } }),
        makeEdge({ from: { node: 'db' }, to: { node: 'db' } }), // self-loop kept for test
      ],
    });
    // Manually construct canvas with the edges (bypass addEdge validation)
    const result = removeNode(canvas as any, 'svc-api');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.edges).toHaveLength(1); // only the db→db edge remains
      expect(result.data.nodes).toHaveLength(1); // only db remains
    }
  });
});

// =====================================================================
// Protocol Compatibility
// =====================================================================

describe('addEdge — protocol compatibility', () => {
  const httpServiceDef: NodeDef = {
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: {
      name: 'http-service',
      namespace: 'compute',
      version: '1.0.0',
      displayName: 'HTTP Service',
      description: 'An HTTP service',
      icon: 'server',
      shape: 'rectangle',
    },
    spec: {
      ports: [
        { name: 'http-in', direction: 'inbound', protocol: ['HTTP', 'HTTPS'] },
        { name: 'http-out', direction: 'outbound', protocol: ['HTTP', 'HTTPS'] },
      ],
    },
  };

  const dbDef: NodeDef = {
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: {
      name: 'database',
      namespace: 'storage',
      version: '1.0.0',
      displayName: 'Database',
      description: 'A database',
      icon: 'database',
      shape: 'cylinder',
    },
    spec: {
      ports: [
        { name: 'sql-in', direction: 'inbound', protocol: ['SQL'] },
        { name: 'sql-out', direction: 'outbound', protocol: ['SQL'] },
      ],
    },
  };

  const grpcServiceDef: NodeDef = {
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: {
      name: 'grpc-service',
      namespace: 'compute',
      version: '1.0.0',
      displayName: 'gRPC Service',
      description: 'A gRPC service',
      icon: 'server',
      shape: 'rectangle',
    },
    spec: {
      ports: [
        { name: 'grpc-in', direction: 'inbound', protocol: ['gRPC'] },
        { name: 'grpc-out', direction: 'outbound', protocol: ['gRPC', 'HTTP'] },
      ],
    },
  };

  it('rejects edge when port protocols are incompatible', () => {
    const registry = registryWith(
      ['compute/http-service', httpServiceDef],
      ['storage/database', dbDef],
    );
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'svc', type: 'compute/http-service' }),
        makeNode({ id: 'db', type: 'storage/database' }),
      ],
    });
    const edge = makeEdge({
      from: { node: 'svc', port: 'http-out' },
      to: { node: 'db', port: 'sql-in' },
    });
    const result = addEdge(canvas, edge, registry);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('PROTOCOL_MISMATCH');
    if (result.error.code !== 'PROTOCOL_MISMATCH') return;
    expect(result.error.message).toContain('http-out');
    expect(result.error.message).toContain('sql-in');
    expect(result.error.message).toContain('no common protocol');
  });

  it('allows edge when port protocols overlap', () => {
    const registry = registryWith(
      ['compute/grpc-service', grpcServiceDef],
      ['compute/http-service', httpServiceDef],
    );
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'grpc', type: 'compute/grpc-service' }),
        makeNode({ id: 'http', type: 'compute/http-service' }),
      ],
    });
    // grpc-out has ['gRPC', 'HTTP'], http-in has ['HTTP', 'HTTPS'] — overlap on HTTP
    const edge = makeEdge({
      from: { node: 'grpc', port: 'grpc-out' },
      to: { node: 'http', port: 'http-in' },
    });
    const result = addEdge(canvas, edge, registry);

    expect(result.ok).toBe(true);
  });

  it('skips check when ports not specified on edge', () => {
    const registry = registryWith(
      ['compute/http-service', httpServiceDef],
      ['storage/database', dbDef],
    );
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'svc', type: 'compute/http-service' }),
        makeNode({ id: 'db', type: 'storage/database' }),
      ],
    });
    // No ports specified → no protocol check
    const edge = makeEdge({
      from: { node: 'svc' },
      to: { node: 'db' },
    });
    const result = addEdge(canvas, edge, registry);

    expect(result.ok).toBe(true);
  });

  it('skips check for cross-scope edges', () => {
    const registry = registryWith(['compute/http-service', httpServiceDef]);
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'svc', type: 'compute/http-service' }),
        makeRefNode({ id: 'remote-svc' }),
      ],
    });
    const edge = makeEdge({
      from: { node: 'svc', port: 'http-out' },
      to: { node: '@remote-svc/db', port: 'sql-in' },
    });
    const result = addEdge(canvas, edge, registry);

    expect(result.ok).toBe(true);
  });

  it('skips check when registry not provided', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'svc', type: 'compute/http-service' }),
        makeNode({ id: 'db', type: 'storage/database' }),
      ],
    });
    const edge = makeEdge({
      from: { node: 'svc', port: 'http-out' },
      to: { node: 'db', port: 'sql-in' },
    });
    const result = addEdge(canvas, edge);

    expect(result.ok).toBe(true);
  });

  it('skips check for ref nodes', () => {
    const registry = registryWith(['compute/http-service', httpServiceDef]);
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'svc', type: 'compute/http-service' }),
        makeRefNode({ id: 'ref-db' }),
      ],
    });
    const edge = makeEdge({
      from: { node: 'svc', port: 'http-out' },
      to: { node: 'ref-db', port: 'sql-in' },
    });
    const result = addEdge(canvas, edge, registry);

    expect(result.ok).toBe(true);
  });
});

describe('unknown keys survive edits', () => {
  const withExtra = <T extends object>(o: T): T => ({ ...o, 'x-extra': { keep: true } }) as T;
  const extraOf = (o: unknown) => (o as Record<string, unknown>)['x-extra'];

  it('updateNode keeps unknown keys', () => {
    const canvas = makeCanvas({ nodes: [withExtra(makeNode({ id: 'n1' }))] });
    const r = updateNode(canvas, 'n1', { displayName: 'New' });
    if (!r.ok) throw new Error('expected ok');
    expect(extraOf(r.data.nodes![0])).toEqual({ keep: true });
  });

  it('updateEdge keeps unknown keys', () => {
    const canvas = makeCanvas({ edges: [withExtra(makeEdge({ from: { node: 'a' }, to: { node: 'b' } }))] });
    const r = updateEdge(canvas, { from: { node: 'a' }, to: { node: 'b' } }, { label: 'x' });
    if (!r.ok) throw new Error('expected ok');
    expect(extraOf(r.data.edges![0])).toEqual({ keep: true });
  });

  it('updateNodePosition keeps unknown keys on the node and the position', () => {
    const canvas = makeCanvas({
      nodes: [withExtra(makeNode({ id: 'n1', position: withExtra({ x: 0, y: 0, width: 50 }) }))],
    });
    const r = updateNodePosition(canvas, 'n1', { x: 10, y: 20 });
    if (!r.ok) throw new Error('expected ok');
    const node = r.data.nodes![0];
    expect(extraOf(node)).toEqual({ keep: true });
    expect(node.position).toMatchObject({ x: 10, y: 20 });
    expect(extraOf(node.position)).toEqual({ keep: true });
  });
});

describe('addEdge — typeless patch entries', () => {
  it('skips the protocol check when an endpoint has no type, instead of throwing', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'api', args: { runtime: 'go' } }),
        { id: 'store', args: { provider: 'MinIO' } } as unknown as Node,
      ],
    });
    const edge = makeEdge({ from: { node: 'api', port: 'http-out' }, to: { node: 'store', port: 'in' } });
    const result = addEdge(canvas, edge, registry);
    expect(result.ok).toBe(true);
  });
});

describe('removeNode and zone contains', () => {
  const zone = (id: string, contains: unknown) => makeNode({ id, type: 'zone/group', contains } as never);

  it('drops the id from every zone that lists it, nested zones and duplicates included, and Undo restores them', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'a' }),
        makeNode({ id: 'b' }),
        zone('outer', ['a', 'inner', 'b']),
        zone('inner', ['a', 'a', 'b']),
        zone('other', ['b']),
      ],
    });
    const result = removeNode(canvas, 'a');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const contains = (id: string) => (result.data.nodes!.find((n) => n.id === id) as { contains?: unknown }).contains;
    expect(contains('outer')).toEqual(['inner', 'b']);
    expect(contains('inner')).toEqual(['b']);
    expect(contains('other')).toEqual(['b']);
    expect(applyPatches(result.data, result.inversePatches)).toEqual(canvas);
  });

  it('keeps an emptied plain list and drops an emptied append list', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' }), zone('z1', ['a']), zone('z2', { append: ['a'] })] });
    const result = removeNode(canvas, 'a');
    if (!result.ok) throw new Error('expected ok');
    const byId = (id: string) => result.data.nodes!.find((n) => n.id === id) as Record<string, unknown>;
    expect(byId('z1').contains).toEqual([]);
    expect('contains' in byId('z2')).toBe(false);
  });
});

describe('removeNode and zone acceptsFrom', () => {
  const zone = (id: string, extra: Record<string, unknown>) => makeNode({ id, type: 'zone/group', trust: 't', ...extra } as never);

  it('drops the id from every acceptsFrom, as one Undo step', () => {
    const canvas = makeCanvas({
      nodes: [zone('gone', {}), zone('keep', {}), zone('p', { acceptsFrom: ['gone', 'keep', 'gone'] }), zone('q', { acceptsFrom: ['gone'] }), zone('r', { acceptsFrom: { append: ['gone'] } }), zone('s', { acceptsFrom: { append: ['gone', 'keep'] } })],
    } as never);
    const result = removeNode(canvas, 'gone');
    if (!result.ok) throw new Error('expected ok');
    const byId = (id: string) => result.data.nodes!.find((n) => n.id === id) as Record<string, unknown>;
    expect(byId('p').acceptsFrom).toEqual(['keep']);
    expect(byId('q').acceptsFrom).toEqual([]);
    expect('acceptsFrom' in byId('r')).toBe(false);
    expect(byId('s').acceptsFrom).toEqual({ append: ['keep'] });
    expect(applyPatches(result.data, result.inversePatches)).toEqual(canvas);
  });
});

describe('edges that differ only by job', () => {
  const setup = () => {
    const c = makeCanvas({ nodes: [makeNode({ id: 'svc' }), makeNode({ id: 'pg', type: 'test-stack/server' })] });
    const one = addEdge(c, { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } });
    expect(one.ok).toBe(true);
    const two = addEdge(one.ok ? one.data : c, { from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } });
    expect(two.ok).toBe(true);
    return two.ok ? two.data : c;
  };

  it('two arrows to one node that differ only by job are two arrows', () => {
    const both = setup();
    expect(both.edges).toHaveLength(2);
    const dup = addEdge(both, { from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } });
    expect(dup.ok === false && dup.error.code).toBe('DUPLICATE_EDGE');
  });

  it('removeEdge removes only the arrow with that job', () => {
    const r = removeEdge(setup(), { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.edges).toHaveLength(1);
    expect(r.data.edges![0].to).toEqual({ node: 'pg', job: 'embeddings' });
  });
});

describe('addEdge protocol check with jobs', () => {
  it('the protocol check reads the port from the job', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'svc', type: 'compute/service' }),
        { id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'orders-db', args: { engine: 'PostgreSQL' } }] },
      ],
    });
    const result = addEdge(
      canvas,
      makeEdge({ from: { node: 'svc', port: 'http-out' }, to: { node: 'pg', job: 'orders-db', port: 'query-in' } }),
      stackRegistry(),
    );
    expect(result.ok).toBe(false);
    if (result.ok || result.error.code !== 'PROTOCOL_MISMATCH') throw new Error('expected PROTOCOL_MISMATCH');
    expect(result.error.message).toContain("'query-in' [SQL, NoSQL]");
  });
});
