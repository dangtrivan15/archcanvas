import { describe, it, expect } from 'vitest';
import { mapCanvasNodes, mapCanvasEdges, mapRemovedNodes, mapRemovedEdges } from '@/components/canvas/mapCanvasData';
import { diffCanvas } from '@/core/diff/engine';
import type { Canvas } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import { stackRegistry } from '../../../helpers/stackTypes';
import { handlesToRemeasure } from '@/components/canvas/mapCanvasData';

function makeCanvas(partial: Partial<Canvas> = {}): Canvas {
  return {
    project: { name: 'Test' },
    nodes: [],
    edges: [],
    ...partial,
  } as Canvas;
}

describe('mapCanvasEdges', () => {
  it('sets isSelected=true for edges whose key is in selectedEdgeKeys', () => {
    const canvas = makeCanvas({
      nodes: [
        { id: 'a', type: 'compute/service' },
        { id: 'b', type: 'compute/service' },
      ],
      edges: [
        { from: { node: 'a' }, to: { node: 'b' } },
      ],
    } as any);

    const selected = new Set(['a→b']);
    const result = mapCanvasEdges({ canvas, selectedEdgeKeys: selected });

    expect(result).toHaveLength(1);
    expect(result[0].data?.isSelected).toBe(true);
  });

  it('sets isSelected=false for edges not in selectedEdgeKeys', () => {
    const canvas = makeCanvas({
      nodes: [
        { id: 'a', type: 'compute/service' },
        { id: 'b', type: 'compute/service' },
      ],
      edges: [
        { from: { node: 'a' }, to: { node: 'b' } },
      ],
    } as any);

    const selected = new Set<string>();
    const result = mapCanvasEdges({ canvas, selectedEdgeKeys: selected });

    expect(result).toHaveLength(1);
    expect(result[0].data?.isSelected).toBe(false);
  });

  it('handles multiple edges with mixed selection', () => {
    const canvas = makeCanvas({
      edges: [
        { from: { node: 'a' }, to: { node: 'b' } },
        { from: { node: 'b' }, to: { node: 'c' } },
        { from: { node: 'c' }, to: { node: 'a' } },
      ],
    } as any);

    const selected = new Set(['a→b', 'c→a']);
    const result = mapCanvasEdges({ canvas, selectedEdgeKeys: selected });

    expect(result).toHaveLength(3);
    expect(result[0].data?.isSelected).toBe(true); // a→b
    expect(result[1].data?.isSelected).toBe(false); // b→c
    expect(result[2].data?.isSelected).toBe(true); // c→a
  });

  it('returns empty array for undefined canvas', () => {
    const result = mapCanvasEdges({ canvas: undefined, selectedEdgeKeys: new Set() });
    expect(result).toEqual([]);
  });

  it('two edges between the same nodes that differ by port get distinct ids, and only the selected one is selected', () => {
    const canvas = makeCanvas({
      edges: [
        { from: { node: 'a', port: 'p1' }, to: { node: 'b' } },
        { from: { node: 'a', port: 'p2' }, to: { node: 'b' } },
      ],
    } as any);

    const result = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set([edgeKeyOf({ node: 'a', port: 'p2' }, { node: 'b' })]) });

    expect(new Set(result.map((e) => e.id)).size).toBe(2);
    expect(result.map((e) => e.data?.isSelected)).toEqual([false, true]);
  });
});

describe('mapCanvasNodes', () => {
  it('does not set width or height on a RefNode — leaves them undefined for natural CSS sizing', () => {
    const canvas = makeCanvas({
      nodes: [{ id: 'sys-1', ref: 'subsystem.yml', position: { x: 0, y: 0 } }],
    } as any);
    const result = mapCanvasNodes({
      canvas,
      resolve: () => undefined,
      canvasesRef: undefined,
    });
    expect(result[0].width).toBeUndefined();
    expect(result[0].height).toBeUndefined();
  });
});

describe('mapCanvasNodes placement', () => {
  const canvas = makeCanvas({
    nodes: [
      { id: 'a', type: 'compute/service' },
      { id: 'b', type: 'compute/service', position: { x: 5, y: 6 } },
    ],
  } as any);
  const base = { canvas, resolve: () => undefined, canvasesRef: undefined };

  it('uses the placed position for a node without one', () => {
    const result = mapCanvasNodes({ ...base, placed: new Map([['a', { x: 30, y: 40 }]]) });
    expect(result.find((n) => n.id === 'a')?.position).toEqual({ x: 30, y: 40 });
    expect(result.find((n) => n.id === 'b')?.position).toEqual({ x: 5, y: 6 });
  });

  it('omits a node with neither position nor placement when placed is given', () => {
    const result = mapCanvasNodes({ ...base, placed: new Map() });
    expect(result.map((n) => n.id)).toEqual(['b']);
  });

  it('keeps (0,0) when placed is not given', () => {
    const result = mapCanvasNodes(base);
    expect(result.find((n) => n.id === 'a')?.position).toEqual({ x: 0, y: 0 });
  });
});

describe('mapCanvasEdges hidden nodes', () => {
  it('omits edges touching hidden nodes', () => {
    const canvas = makeCanvas({
      nodes: [
        { id: 'a', type: 'compute/service' },
        { id: 'b', type: 'compute/service' },
        { id: 'c', type: 'compute/service' },
      ],
      edges: [
        { from: { node: 'a' }, to: { node: 'b' } },
        { from: { node: 'b' }, to: { node: 'c' } },
      ],
    } as any);
    const result = mapCanvasEdges({
      canvas,
      selectedEdgeKeys: new Set(),
      hiddenNodeIds: new Set(['c']),
    });
    expect(result.map((e) => e.id)).toEqual(['a→b']);
  });
});

describe('mapRemovedNodes', () => {
  it('returns empty array when diff is undefined', () => {
    const result = mapRemovedNodes({ diff: undefined, baseCanvas: undefined, resolve: () => undefined });
    expect(result).toEqual([]);
  });

  it('draws removed ghosts beneath live nodes so they never cover one', () => {
    // A ghost is opaque (its text must meet 4.5:1), and one without a saved position lands at
    // {0,0}, where a live node may sit; drawn on top it would hide that live node entirely.
    const baseCanvas = makeCanvas({ nodes: [{ id: 'old-node', type: 'compute/service' }] } as any);
    const currentCanvas = makeCanvas({ nodes: [] } as any);
    const diff = diffCanvas(baseCanvas, currentCanvas, 'test');

    const [ghost] = mapRemovedNodes({ diff, baseCanvas, resolve: () => undefined });
    expect(ghost.zIndex).toBeLessThan(0);
  });

  it('creates ghost nodes for removed items', () => {
    const baseCanvas = makeCanvas({
      nodes: [
        { id: 'old-node', type: 'compute/service', position: { x: 100, y: 200 } },
        { id: 'kept-node', type: 'storage/database' },
      ],
    } as any);

    const currentCanvas = makeCanvas({
      nodes: [{ id: 'kept-node', type: 'storage/database' }],
    } as any);

    const diff = diffCanvas(baseCanvas, currentCanvas, 'test');

    const result = mapRemovedNodes({ diff, baseCanvas, resolve: () => undefined });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('old-node');
    expect(result[0].data.diffStatus).toBe('removed');
    expect(result[0].position).toEqual({ x: 100, y: 200 });
    expect(result[0].selectable).toBe(false);
    expect(result[0].draggable).toBe(false);
    expect(result[0].connectable).toBe(false);
  });

  it('does not include non-removed nodes', () => {
    const baseCanvas = makeCanvas({
      nodes: [
        { id: 'n1', type: 'compute/service' },
        { id: 'n2', type: 'storage/database' },
      ],
    } as any);

    // n1 modified (type changed), n2 still present
    const currentCanvas = makeCanvas({
      nodes: [
        { id: 'n1', type: 'compute/function' },
        { id: 'n2', type: 'storage/database' },
      ],
    } as any);

    const diff = diffCanvas(baseCanvas, currentCanvas, 'test');

    const result = mapRemovedNodes({ diff, baseCanvas, resolve: () => undefined });
    expect(result).toHaveLength(0);
  });
});

describe('mapRemovedEdges', () => {
  it('returns empty array when diff is undefined', () => {
    const result = mapRemovedEdges({ diff: undefined, baseCanvas: undefined });
    expect(result).toEqual([]);
  });

  it('creates ghost edges for removed edges', () => {
    const baseCanvas = makeCanvas({
      nodes: [
        { id: 'a', type: 'compute/service' },
        { id: 'b', type: 'compute/service' },
      ],
      edges: [
        { from: { node: 'a' }, to: { node: 'b' }, protocol: 'HTTP' },
      ],
    } as any);

    const currentCanvas = makeCanvas({
      nodes: [
        { id: 'a', type: 'compute/service' },
        { id: 'b', type: 'compute/service' },
      ],
      edges: [],
    } as any);

    const diff = diffCanvas(baseCanvas, currentCanvas, 'test');

    const result = mapRemovedEdges({ diff, baseCanvas });
    expect(result).toHaveLength(1);
    expect(result[0].data?.diffStatus).toBe('removed');
    expect(result[0].source).toBe('a');
    expect(result[0].target).toBe('b');
    expect(result[0].selectable).toBe(false);
  });

  it('does not include non-removed edges', () => {
    const baseCanvas = makeCanvas({
      edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
    } as any);

    // Same edge, but protocol changed (modified, not removed)
    const currentCanvas = makeCanvas({
      edges: [{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'gRPC' }],
    } as any);

    const diff = diffCanvas(baseCanvas, currentCanvas, 'test');

    const result = mapRemovedEdges({ diff, baseCanvas });
    expect(result).toHaveLength(0);
  });
});

describe('mapCanvasEdges port handles', () => {
  const def = (ports: { name: string; direction: 'inbound' | 'outbound' }[]) => ({ spec: { ports } }) as any;
  const defs: Record<string, unknown> = {
    't/a': def([{ name: 'out1', direction: 'outbound' }, { name: 'in-on-a', direction: 'inbound' }]),
    't/b': def([{ name: 'in1', direction: 'inbound' }]),
  };
  const canvas = makeCanvas({
    nodes: [{ id: 'a', type: 't/a' }, { id: 'b', type: 't/b' }],
    edges: [
      { from: { node: 'a', port: 'out1' }, to: { node: 'b', port: 'in1' } },
      { from: { node: 'a', port: 'in-on-a' }, to: { node: 'b', port: 'nope' } },
      { from: { node: 'a' }, to: { node: 'b' } },
      { from: { node: '@sub/x', port: 'out1' }, to: { node: 'b', port: 'in1' } },
    ],
  } as any);

  it('uses a port as the handle only when the node type declares it in that direction', () => {
    const result = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve: (t) => defs[t] as any });
    expect(result.map((e) => [e.sourceHandle, e.targetHandle])).toEqual([
      ['out1', 'in1'],
      [undefined, undefined],
      [undefined, undefined],
      [undefined, 'in1'],
    ]);
  });
});

describe('jobs on the canvas', () => {
  const registry = stackRegistry();
  const resolve = (t: string) => registry.resolve(t);
  const twoJobs = {
    id: 'srv',
    type: 'test-stack/server',
    jobs: [
      { type: 'data/database', name: 'orders-db' },
      { type: 'ai/vector-store', name: 'embeddings' },
    ],
  };
  const oneJob = { id: 'srv', type: 'test-stack/server', jobs: [{ type: 'ai/vector-store', name: 'embeddings' }] };
  const client = { id: 'cli', type: 'compute/service' };

  it('a node with two jobs carries a labeled group per job with that job\'s ports', () => {
    const [node] = mapCanvasNodes({ canvas: makeCanvas({ nodes: [twoJobs] } as any), resolve, canvasesRef: undefined });
    const groups = node.data.jobGroups!;
    expect(groups.map((g) => [g.name, g.label])).toEqual([
      ['orders-db', 'Database · orders-db'],
      ['embeddings', 'Vector Store · embeddings'],
    ]);
    expect(groups[0].inbound.map((p) => p.name)).toEqual(['query-in']);
    expect(groups[0].outbound.map((p) => p.name)).toEqual(['replication-out']);
    expect(groups[1].inbound.map((p) => p.name)).toEqual(['embed-in', 'query-in']);
    expect(groups[1].outbound.map((p) => p.name)).toEqual(['query-out']);
    expect(node.data.jobPorts).toBeUndefined();
  });

  it('a one-job node carries its job\'s ports and no groups', () => {
    const [node] = mapCanvasNodes({ canvas: makeCanvas({ nodes: [oneJob] } as any), resolve, canvasesRef: undefined });
    expect(node.data.jobGroups).toBeUndefined();
    expect(node.data.jobPorts!.map((p) => p.name)).toEqual(['embed-in', 'query-in', 'query-out']);
  });

  it('an arrow naming a job ends on that job\'s port handle', () => {
    const canvas = makeCanvas({
      nodes: [twoJobs, client],
      edges: [
        { from: { node: 'cli' }, to: { node: 'srv', job: 'embeddings', port: 'query-in' } },
        { from: { node: 'srv', job: 'orders-db', port: 'replication-out' }, to: { node: 'cli' } },
        { from: { node: 'srv', port: 'backup-out' }, to: { node: 'cli' } },
      ],
    } as any);
    const edges = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve });
    expect(edges[0].targetHandle).toBe('job:embeddings#query-in');
    expect(edges[1].sourceHandle).toBe('job:orders-db#replication-out');
    expect(edges[2].sourceHandle).toBe('backup-out');
  });

  it('a portless arrow to a job ends on the group\'s first handle in that direction', () => {
    const canvas = makeCanvas({
      nodes: [twoJobs, client],
      edges: [
        { from: { node: 'cli' }, to: { node: 'srv', job: 'embeddings' } },
        { from: { node: 'srv', job: 'embeddings' }, to: { node: 'cli' } },
        { from: { node: 'cli' }, to: { node: 'srv', job: 'nope' } },
      ],
    } as any);
    const edges = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve });
    expect(edges[0].targetHandle).toBe('job:embeddings#embed-in');
    expect(edges[1].sourceHandle).toBe('job:embeddings#query-out');
    expect(edges[2].targetHandle).toBeUndefined();
  });

  it('a one-job node maps a job port to its handle', () => {
    const canvas = makeCanvas({
      nodes: [oneJob, client],
      edges: [{ from: { node: 'cli' }, to: { node: 'srv', port: 'query-in' } }],
    } as any);
    const edges = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve });
    expect(edges[0].targetHandle).toBe('query-in');
  });

  it('changing a node\'s jobs remeasures its handles', () => {
    const map = (n: unknown) => mapCanvasNodes({ canvas: makeCanvas({ nodes: [n] } as any), resolve, canvasesRef: undefined });
    const sized = (nodes: ReturnType<typeof map>) => nodes.map((n) => ({ ...n, measured: { width: 100, height: 50 } }));
    const prev = sized(map(oneJob));
    expect(handlesToRemeasure(prev, sized(map(twoJobs)))).toEqual(['srv']);
    expect(handlesToRemeasure(prev, sized(map({ ...oneJob })))).toEqual([]);
  });

  it('a job whose type does not resolve gets a group with the default handles', () => {
    const canvas = makeCanvas({
      nodes: [{ id: 'srv', type: 'test-stack/server', jobs: [{ type: 'x/gone', name: 'a' }, { type: 'x/gone', name: 'b' }] }, client],
      edges: [{ from: { node: 'cli' }, to: { node: 'srv', job: 'a' } }],
    } as any);
    const [node] = mapCanvasNodes({ canvas, resolve, canvasesRef: undefined });
    expect(node.data.jobGroups!.map((g) => [g.name, g.inbound, g.outbound])).toEqual([['a', [], []], ['b', [], []]]);
    expect(mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve })[0].targetHandle).toBe('job:a:in');
  });

  it('a one-job node maps a port both the type and the job declare to the own handle', () => {
    const both = (ports: any[]) => ({ spec: { ports } }) as any;
    const defs: Record<string, any> = {
      'o/t': both([{ name: 'query-in', direction: 'inbound' }]),
      'j/t': both([{ name: 'query-in', direction: 'inbound' }]),
    };
    const canvas = makeCanvas({
      nodes: [{ id: 'srv', type: 'o/t', jobs: [{ type: 'j/t', name: 'j' }] }, client],
      edges: [{ from: { node: 'cli' }, to: { node: 'srv', port: 'query-in' } }],
    } as any);
    const edges = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve: (t) => defs[t] });
    expect(edges[0].targetHandle).toBe('query-in');
  });

  it('a one-job node maps a job outbound port to a source handle when the type has that name inbound', () => {
    const defs: Record<string, any> = {
      'o/t': { spec: { ports: [{ name: 'x', direction: 'inbound' }] } },
      'j/t': { spec: { ports: [{ name: 'x', direction: 'outbound' }] } },
    };
    const canvas = makeCanvas({
      nodes: [{ id: 'srv', type: 'o/t', jobs: [{ type: 'j/t', name: 'j' }] }, client],
      edges: [
        { from: { node: 'srv', port: 'x' }, to: { node: 'cli' } },
        { from: { node: 'cli' }, to: { node: 'srv', port: 'x' } },
      ],
    } as any);
    const edges = mapCanvasEdges({ canvas, selectedEdgeKeys: new Set(), resolve: (t) => defs[t] });
    expect(edges[0].sourceHandle).toBe('x');
    expect(edges[1].targetHandle).toBe('x');
  });
});
