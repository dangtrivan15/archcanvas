import { describe, it, expect } from 'vitest';
import { validateNode, validateEdge, validateCanvas } from '@/core/graph/validation';
import type { Node } from '@/types';
import {
  makeCanvas,
  makeNode,
  makeRefNode,
  makeEdge,
  makeEntity,
  serviceNodeDef,
  registryWith,
  makeMockRegistry,
} from './helpers';
import { stackRegistry } from '../../helpers/stackTypes';
import type { NodeJob } from '@/types';

// --- validateNode ---

describe('validateNode', () => {
  it('returns empty array for a ref node', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const result = validateNode(makeRefNode(), registry);
    expect(result).toEqual([]);
  });

  it('warns on unknown node type', () => {
    const registry = makeMockRegistry();
    const node = makeNode({ type: 'unknown/thing' });
    const result = validateNode(node, registry);
    expect(result).toEqual([
      { code: 'UNKNOWN_NODE_TYPE', type: 'unknown/thing' },
    ]);
  });

  it('returns empty array when node is valid', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ args: { runtime: 'node' } });
    const result = validateNode(node, registry);
    expect(result).toEqual([]);
  });

  it('warns on required arg missing', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ args: {} }); // missing 'runtime' (required)
    const result = validateNode(node, registry);
    expect(result).toContainEqual({
      code: 'INVALID_ARG',
      nodeId: 'test-node',
      arg: 'runtime',
      reason: 'required argument missing',
    });
  });

  it('warns on invalid enum value', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ args: { runtime: 'python' } });
    const result = validateNode(node, registry);
    expect(result).toContainEqual({
      code: 'INVALID_ARG',
      nodeId: 'test-node',
      arg: 'runtime',
      reason: 'invalid enum value, expected one of [node, go, rust]',
    });
  });

  it('warns on unknown argument', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ args: { runtime: 'node', bogus: 'val' } });
    const result = validateNode(node, registry);
    expect(result).toContainEqual({
      code: 'INVALID_ARG',
      nodeId: 'test-node',
      arg: 'bogus',
      reason: 'unknown argument',
    });
  });
});

// --- validateEdge ---

describe('validateEdge', () => {
  it('returns empty array when no ports specified', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    const edge = makeEdge({ from: { node: 'a' }, to: { node: 'b' } });
    const result = validateEdge(edge, canvas, registry);
    expect(result).toEqual([]);
  });

  it('warns on unknown port', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    const edge = makeEdge({
      from: { node: 'a', port: 'nonexistent' },
      to: { node: 'b' },
    });
    const result = validateEdge(edge, canvas, registry);
    expect(result).toContainEqual({
      code: 'UNKNOWN_PORT',
      nodeId: 'a',
      port: 'nonexistent',
    });
  });

  it('warns on port direction mismatch (inbound used as from)', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    // 'http-in' is inbound, but used in the 'from' position (should be outbound)
    const edge = makeEdge({
      from: { node: 'a', port: 'http-in' },
      to: { node: 'b' },
    });
    const result = validateEdge(edge, canvas, registry);
    expect(result).toContainEqual({
      code: 'INVALID_PORT_DIRECTION',
      nodeId: 'a',
      port: 'http-in',
      expected: 'outbound',
    });
  });

  it('skips port checks when node type is unknown', () => {
    const registry = makeMockRegistry(); // empty — no types resolve
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a', type: 'unknown/x' })],
    });
    const edge = makeEdge({
      from: { node: 'a', port: 'anything' },
      to: { node: 'b' },
    });
    const result = validateEdge(edge, canvas, registry);
    expect(result).toEqual([]);
  });

  it('skips port checks for @ cross-scope references', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' })],
    });
    const edge = makeEdge({
      from: { node: 'a', port: 'http-out' },
      to: { node: '@db-svc/db-postgres', port: 'sql-in' },
    });
    const result = validateEdge(edge, canvas, registry);
    // Only from-port checked, to-port skipped because @ prefix
    expect(result).toEqual([]);
  });

  it('validates correct port directions', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
    });
    const edge = makeEdge({
      from: { node: 'a', port: 'http-out' },
      to: { node: 'b', port: 'http-in' },
    });
    const result = validateEdge(edge, canvas, registry);
    expect(result).toEqual([]);
  });
});

// --- validateCanvas ---

describe('validateCanvas', () => {
  it('combines node and edge warnings', () => {
    const registry = makeMockRegistry(); // empty — all types unknown
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a', type: 'x/y' }), makeNode({ id: 'b', type: 'x/z' })],
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    const result = validateCanvas(canvas, registry);
    expect(result).toContainEqual({ code: 'UNKNOWN_NODE_TYPE', type: 'x/y' });
    expect(result).toContainEqual({ code: 'UNKNOWN_NODE_TYPE', type: 'x/z' });
  });

  it('detects unreferenced entities', () => {
    const registry = makeMockRegistry();
    const canvas = makeCanvas({
      entities: [makeEntity({ name: 'Order' }), makeEntity({ name: 'User' })],
      edges: [
        makeEdge({
          from: { node: 'a' },
          to: { node: 'b' },
          entities: ['Order'],
        }),
      ],
    });
    const result = validateCanvas(canvas, registry);
    expect(result).toContainEqual({
      code: 'ENTITY_UNREFERENCED',
      name: 'User',
    });
    expect(result).not.toContainEqual({
      code: 'ENTITY_UNREFERENCED',
      name: 'Order',
    });
  });

  it('deduplicates warnings', () => {
    const registry = makeMockRegistry();
    // Two nodes with the same unknown type
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'a', type: 'unknown/dup' }),
        makeNode({ id: 'b', type: 'unknown/dup' }),
      ],
    });
    const result = validateCanvas(canvas, registry);
    const unknownTypeWarnings = result.filter(
      (w) => w.code === 'UNKNOWN_NODE_TYPE' && w.type === 'unknown/dup',
    );
    // Each node produces its own warning with the same code+type — both kept because
    // they come from different nodes (but the warning payload is identical here, so
    // dedup collapses them to one)
    expect(unknownTypeWarnings).toHaveLength(1);
  });

  it('returns empty array for a clean canvas', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'a', args: { runtime: 'node' } }),
        makeNode({ id: 'b', args: { runtime: 'go' } }),
      ],
      edges: [
        makeEdge({
          from: { node: 'a', port: 'http-out' },
          to: { node: 'b', port: 'http-in' },
          entities: ['Order'],
        }),
      ],
      entities: [makeEntity({ name: 'Order' })],
    });
    const result = validateCanvas(canvas, registry);
    expect(result).toEqual([]);
  });
});

// --- VERSION_MISMATCH ---

describe('VERSION_MISMATCH', () => {
  it('does not warn when version satisfies caret constraint', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ type: 'compute/service@^1.0.0', args: { runtime: 'node' } });
    const result = validateNode(node, registry);
    expect(result.filter(w => w.code === 'VERSION_MISMATCH')).toHaveLength(0);
  });

  it('warns when version does not satisfy caret constraint', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ id: 'svc-1', type: 'compute/service@^2.0.0', args: { runtime: 'node' } });
    const result = validateNode(node, registry);
    expect(result).toContainEqual({
      code: 'VERSION_MISMATCH',
      nodeId: 'svc-1',
      type: 'compute/service@^2.0.0',
      constraint: '^2.0.0',
      actual: '1.0.0',
    });
  });

  it('does not warn for bare type without version constraint', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const node = makeNode({ type: 'compute/service', args: { runtime: 'node' } });
    const result = validateNode(node, registry);
    expect(result.filter(w => w.code === 'VERSION_MISMATCH')).toHaveLength(0);
  });

  it('deduplicates VERSION_MISMATCH in validateCanvas', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'a', type: 'compute/service@^2.0.0' }),
        makeNode({ id: 'b', type: 'compute/service@^2.0.0' }),
      ],
    });
    const result = validateCanvas(canvas, registry);
    // Two different nodeIds produce different dedup keys, so both should appear
    const versionWarnings = result.filter(w => w.code === 'VERSION_MISMATCH');
    expect(versionWarnings).toHaveLength(2);
  });
});

// --- Typeless patch entries ---

describe('typeless patch entries', () => {
  // An extending project's entry that only enriches a base node carries no type.
  const typeless = { id: 'store', args: { provider: 'MinIO' } } as unknown as Node;

  it('validateNode has nothing to analyse and does not throw', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    expect(validateNode(typeless, registry)).toEqual([]);
  });

  it('validateEdge skips a port on a typeless endpoint', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a', args: { runtime: 'go' } }), typeless],
      edges: [makeEdge({ from: { node: 'a', port: 'http-out' }, to: { node: 'store', port: 'in' } })],
    });
    expect(validateEdge(canvas.edges![0], canvas, registry)).toEqual([]);
  });

  it('validateCanvas over a canvas holding one does not throw', () => {
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a', args: { runtime: 'go' } }), typeless] });
    expect(validateCanvas(canvas, registry)).toEqual([]);
  });
});

// --- jobs ---

describe('jobs', () => {
  const reg = stackRegistry();
  const job = (type: string, name: string, args?: Record<string, string>): NodeJob => ({ type, name, ...(args ? { args } : {}) });
  const stack = (jobs: NodeJob[]): Node => ({ id: 'pg', type: 'test-stack/server', jobs });
  const twoJobs = stack([
    job('data/database', 'orders-db', { engine: 'PostgreSQL' }),
    job('ai/vector-store', 'embeddings', { engine: 'pgvector' }),
  ]);
  const canvasOf = (...nodes: Node[]) => makeCanvas({ nodes: [...nodes, makeNode({ id: 'svc' })] });

  it('a job of a type the node type does not implement gives JOB_TYPE_NOT_ALLOWED', () => {
    const w = validateNode(stack([job('compute/service', 'api')]), reg);
    expect(w).toContainEqual({ code: 'JOB_TYPE_NOT_ALLOWED', nodeId: 'pg', job: 'api', type: 'compute/service', reason: 'not-implemented' });
  });

  it('any job on a type with no implements is not allowed', () => {
    const w = validateNode(makeNode({ id: 'svc', jobs: [job('data/database', 'db', { engine: 'PostgreSQL' })] }), reg);
    expect(w).toEqual([{ code: 'JOB_TYPE_NOT_ALLOWED', nodeId: 'svc', job: 'db', type: 'data/database', reason: 'not-implemented' }]);
  });

  it('a job whose type is a stack is not allowed (stack-type)', () => {
    const w = validateNode({ id: 'r', type: 'test-stack/replica', jobs: [job('test-stack/server', 'srv')] }, reg);
    expect(w).toEqual([{ code: 'JOB_TYPE_NOT_ALLOWED', nodeId: 'r', job: 'srv', type: 'test-stack/server', reason: 'stack-type' }]);
  });

  it('an unresolvable job type gives UNKNOWN_JOB_TYPE', () => {
    const w = validateNode(stack([job('nope/missing', 'x')]), reg);
    expect(w).toEqual([{ code: 'UNKNOWN_JOB_TYPE', nodeId: 'pg', job: 'x', type: 'nope/missing' }]);
  });

  it('valid jobs give no warnings', () => {
    expect(validateNode(twoJobs, reg)).toEqual([]);
  });

  it("a job's args are checked against its type, naming the job", () => {
    const w = validateNode(stack([job('data/database', 'orders-db', { engine: 'PostgreSQL', colour: 'red' })]), reg);
    expect(w).toContainEqual({ code: 'INVALID_ARG', nodeId: 'pg', job: 'orders-db', arg: 'colour', reason: 'unknown argument' });
  });

  it('a job missing a required arg and a bad enum value are reported with the job', () => {
    const w = validateNode(stack([job('data/database', 'a'), job('ai/vector-store', 'b', { engine: 'Nope' })]), reg);
    expect(w).toContainEqual({ code: 'INVALID_ARG', nodeId: 'pg', job: 'a', arg: 'engine', reason: 'required argument missing' });
    expect(w).toContainEqual(expect.objectContaining({ code: 'INVALID_ARG', job: 'b', arg: 'engine' }));
  });

  it('an arrow with no job on a node with two jobs gives EDGE_JOB_MISSING; an own-port arrow does not', () => {
    const canvas = canvasOf(twoJobs);
    const bare = makeEdge({ from: { node: 'svc' }, to: { node: 'pg' } });
    expect(validateEdge(bare, canvas, reg)).toEqual([{ code: 'EDGE_JOB_MISSING', nodeId: 'pg', from: 'svc', to: 'pg' }]);
    const own = makeEdge({ from: { node: 'pg', port: 'backup-out' }, to: { node: 'svc' } });
    expect(validateEdge(own, canvas, reg)).toEqual([]);
  });

  it('an arrow naming a job the node lacks gives EDGE_JOB_UNKNOWN, also on a node without jobs and on a ref node', () => {
    const canvas = canvasOf(twoJobs, makeRefNode({ id: 'rn' }));
    const on = (node: string) => validateEdge(makeEdge({ from: { node: 'svc' }, to: { node, job: 'ghost' } }), canvas, reg);
    expect(on('pg')).toEqual([{ code: 'EDGE_JOB_UNKNOWN', nodeId: 'pg', job: 'ghost', from: 'svc', to: 'pg' }]);
    expect(on('svc')).toEqual([{ code: 'EDGE_JOB_UNKNOWN', nodeId: 'svc', job: 'ghost', from: 'svc', to: 'svc' }]);
    expect(on('rn')).toEqual([{ code: 'EDGE_JOB_UNKNOWN', nodeId: 'rn', job: 'ghost', from: 'svc', to: 'rn' }]);
  });

  it('an arrow that names no job, or a job the node lacks, gets only the job warning, not a port one', () => {
    const canvas = canvasOf(twoJobs);
    const missing = makeEdge({ from: { node: 'svc' }, to: { node: 'pg', port: 'query-in' } });
    expect(validateEdge(missing, canvas, reg)).toEqual([{ code: 'EDGE_JOB_MISSING', nodeId: 'pg', from: 'svc', to: 'pg' }]);
    const unknown = makeEdge({ from: { node: 'svc' }, to: { node: 'pg', job: 'ghost', port: 'query-in' } });
    expect(validateEdge(unknown, canvas, reg)).toEqual([{ code: 'EDGE_JOB_UNKNOWN', nodeId: 'pg', job: 'ghost', from: 'svc', to: 'pg' }]);
  });

  it('an arrow naming an existing job gives no warning', () => {
    const e = makeEdge({ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db', port: 'query-in' } });
    expect(validateEdge(e, canvasOf(twoJobs), reg)).toEqual([]);
  });

  it('a port is checked against the job the arrow reaches', () => {
    const e = makeEdge({ from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings', port: 'replication-out' } });
    expect(validateEdge(e, canvasOf(twoJobs), reg)).toEqual([
      { code: 'UNKNOWN_PORT', nodeId: 'pg', job: 'embeddings', port: 'replication-out' },
    ]);
    const wrongDir = makeEdge({ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db', port: 'replication-out' } });
    expect(validateEdge(wrongDir, canvasOf(twoJobs), reg)).toEqual([
      { code: 'INVALID_PORT_DIRECTION', nodeId: 'pg', job: 'orders-db', port: 'replication-out', expected: 'inbound' },
    ]);
  });

  it('a one-job node takes a port of its job without a job on the arrow', () => {
    const one = stack([job('data/database', 'orders-db', { engine: 'PostgreSQL' })]);
    const e = makeEdge({ from: { node: 'svc' }, to: { node: 'pg', port: 'query-in' } });
    expect(validateEdge(e, canvasOf(one), reg)).toEqual([]);
  });

  it('validateCanvas dedupes job warnings by their fields', () => {
    const canvas = canvasOf(twoJobs);
    canvas.edges = [
      makeEdge({ from: { node: 'svc' }, to: { node: 'pg' } }),
      makeEdge({ from: { node: 'svc', port: 'http-out' }, to: { node: 'pg' } }),
    ];
    expect(validateCanvas(canvas, reg).filter((w) => w.code === 'EDGE_JOB_MISSING')).toHaveLength(1);
  });
});
