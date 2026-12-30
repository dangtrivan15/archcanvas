import { describe, it, expect } from 'vitest';
import {
  serializeSelection,
  deserializeForPaste,
  generateNodeId,
  type ClipboardPayload,
} from '@/core/graph/clipboard';
import { jobsOf } from '@/core/graph/jobs';
import { isZoneNode, type Node } from '@/types';
import { makeCanvas, makeNode, makeRefNode, makeEdge } from './helpers';

// =====================================================================
// serializeSelection
// =====================================================================

describe('serializeSelection', () => {
  it('returns null for empty selection', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'n1' })],
    });
    const result = serializeSelection(canvas, new Set(), 'root');
    expect(result).toBeNull();
  });

  it('returns null when selected IDs match no nodes', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'n1' })],
    });
    const result = serializeSelection(canvas, new Set(['nonexistent']), 'root');
    expect(result).toBeNull();
  });

  it('serializes selected nodes only', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'n1', displayName: 'A' }),
        makeNode({ id: 'n2', displayName: 'B' }),
        makeNode({ id: 'n3', displayName: 'C' }),
      ],
    });

    const result = serializeSelection(canvas, new Set(['n1', 'n3']), 'root');
    expect(result).not.toBeNull();
    expect(result!.nodes).toHaveLength(2);
    expect(result!.nodes.map((n) => n.id)).toEqual(['n1', 'n3']);
    expect(result!.sourceCanvasId).toBe('root');
  });

  it('includes only internal edges (both endpoints selected)', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'n1' }),
        makeNode({ id: 'n2' }),
        makeNode({ id: 'n3' }),
      ],
      edges: [
        makeEdge({ from: { node: 'n1' }, to: { node: 'n2' } }),
        makeEdge({ from: { node: 'n1' }, to: { node: 'n3' } }),
        makeEdge({ from: { node: 'n2' }, to: { node: 'n3' } }),
      ],
    });

    // Select n1 and n2 — only the n1→n2 edge should be included
    const result = serializeSelection(canvas, new Set(['n1', 'n2']), 'root');
    expect(result!.edges).toHaveLength(1);
    expect(result!.edges[0].from.node).toBe('n1');
    expect(result!.edges[0].to.node).toBe('n2');
  });

  it('excludes edges when only one endpoint is selected', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })],
      edges: [makeEdge({ from: { node: 'n1' }, to: { node: 'n2' } })],
    });

    const result = serializeSelection(canvas, new Set(['n1']), 'root');
    expect(result!.edges).toHaveLength(0);
  });

  it('includes cross-scope edges when ref-node is selected', () => {
    const canvas = makeCanvas({
      nodes: [
        makeRefNode({ id: 'sub1', ref: 'sub1.yaml' }),
        makeNode({ id: 'n1' }),
      ],
      edges: [
        makeEdge({ from: { node: '@sub1/inner' }, to: { node: 'n1' } }),
      ],
    });

    const result = serializeSelection(canvas, new Set(['sub1', 'n1']), 'root');
    expect(result!.edges).toHaveLength(1);
  });

  it('deep-clones nodes — modifying result does not affect source', () => {
    const originalNode = makeNode({ id: 'n1', displayName: 'Original' });
    const canvas = makeCanvas({ nodes: [originalNode] });

    const result = serializeSelection(canvas, new Set(['n1']), 'root');
    (result!.nodes[0] as any).displayName = 'Modified';

    expect(originalNode.displayName).toBe('Original');
  });

  it('serializes RefNode correctly', () => {
    const canvas = makeCanvas({
      nodes: [makeRefNode({ id: 'sub1', ref: 'sub1.yaml' })],
    });

    const result = serializeSelection(canvas, new Set(['sub1']), 'root');
    expect(result!.nodes).toHaveLength(1);
    const node = result!.nodes[0];
    expect('ref' in node).toBe(true);
    if ('ref' in node) {
      expect(node.ref).toBe('sub1.yaml');
    }
  });
});

// =====================================================================
// deserializeForPaste
// =====================================================================

describe('deserializeForPaste', () => {
  it('generates new IDs for all nodes', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })],
      edges: [],
      sourceCanvasId: 'root',
    };

    const { nodes, idMap } = deserializeForPaste(payload);

    expect(nodes).toHaveLength(2);
    expect(nodes[0].id).not.toBe('n1');
    expect(nodes[1].id).not.toBe('n2');
    expect(nodes[0].id).toMatch(/^node-[a-f0-9]{8}$/);
    expect(nodes[1].id).toMatch(/^node-[a-f0-9]{8}$/);
    expect(idMap.get('n1')).toBe(nodes[0].id);
    expect(idMap.get('n2')).toBe(nodes[1].id);
  });

  it('offsets positions by default (30, 30)', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1', position: { x: 100, y: 200 } })],
      edges: [],
      sourceCanvasId: 'root',
    };

    const { nodes } = deserializeForPaste(payload);
    expect(nodes[0].position).toEqual({ x: 130, y: 230 });
  });

  it('applies custom position offset', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1', position: { x: 100, y: 200 } })],
      edges: [],
      sourceCanvasId: 'root',
    };

    const { nodes } = deserializeForPaste(payload, {
      positionOffset: { dx: 50, dy: -10 },
    });
    expect(nodes[0].position).toEqual({ x: 150, y: 190 });
  });

  it('handles nodes without position', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1' })],
      edges: [],
      sourceCanvasId: 'root',
    };

    // Should not throw
    const { nodes } = deserializeForPaste(payload);
    expect(nodes[0].position).toBeUndefined();
  });

  it('remaps edge endpoints to new IDs', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })],
      edges: [makeEdge({ from: { node: 'n1' }, to: { node: 'n2' } })],
      sourceCanvasId: 'root',
    };

    const { nodes, edges } = deserializeForPaste(payload);
    expect(edges).toHaveLength(1);
    expect(edges[0].from.node).toBe(nodes[0].id);
    expect(edges[0].to.node).toBe(nodes[1].id);
  });

  it("paste keeps a node's jobs and its arrows' jobs", () => {
    const jobs = [
      { type: 'data/database', name: 'database' },
      { type: 'ai/vector-store', name: 'vector-store' },
    ];
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1', jobs }), makeNode({ id: 'n2' })],
      edges: [makeEdge({ from: { node: 'n1', job: 'database' }, to: { node: 'n2' } })],
      sourceCanvasId: 'root',
    };

    const { nodes, edges } = deserializeForPaste(payload);
    expect(jobsOf(nodes[0])).toEqual(jobs);
    expect(edges[0].from).toEqual({ node: nodes[0].id, job: 'database' });
  });

  it('preserves edge ports during remapping', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })],
      edges: [
        makeEdge({
          from: { node: 'n1', port: 'http-out' },
          to: { node: 'n2', port: 'http-in' },
        }),
      ],
      sourceCanvasId: 'root',
    };

    const { edges } = deserializeForPaste(payload);
    expect(edges[0].from.port).toBe('http-out');
    expect(edges[0].to.port).toBe('http-in');
  });

  it('remaps cross-scope refs in edges', () => {
    const payload: ClipboardPayload = {
      nodes: [
        makeRefNode({ id: 'sub1', ref: 'sub1.yaml' }),
        makeNode({ id: 'n1' }),
      ],
      edges: [
        makeEdge({ from: { node: '@sub1/inner' }, to: { node: 'n1' } }),
      ],
      sourceCanvasId: 'root',
    };

    const { nodes: _nodes, edges, idMap } = deserializeForPaste(payload);
    const newSubId = idMap.get('sub1')!;
    expect(edges).toHaveLength(1);
    expect(edges[0].from.node).toBe(`@${newSubId}/inner`);
    expect(edges[0].to.node).toBe(idMap.get('n1'));
  });

  it('drops edges referencing nodes outside the payload', () => {
    // This can happen if edge data gets out of sync
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1' })],
      edges: [makeEdge({ from: { node: 'n1' }, to: { node: 'n-external' } })],
      sourceCanvasId: 'root',
    };

    const { edges } = deserializeForPaste(payload);
    expect(edges).toHaveLength(0);
  });

  it('deep-clones — modifying result does not affect payload', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1', displayName: 'Original' })],
      edges: [],
      sourceCanvasId: 'root',
    };

    const { nodes } = deserializeForPaste(payload);
    (nodes[0] as any).displayName = 'Modified';

    expect(payload.nodes[0]).toHaveProperty('displayName', 'Original');
  });

  it('preserves all node properties (args, description, etc.)', () => {
    const payload: ClipboardPayload = {
      nodes: [
        makeNode({
          id: 'n1',
          displayName: 'My Service',
          description: 'A test service',
          args: { runtime: 'node', replicas: 3 },
          position: { x: 10, y: 20, width: 100, height: 50 },
        }),
      ],
      edges: [],
      sourceCanvasId: 'root',
    };

    const { nodes } = deserializeForPaste(payload);
    const node = nodes[0] as any;
    expect(node.displayName).toBe('My Service');
    expect(node.description).toBe('A test service');
    expect(node.args).toEqual({ runtime: 'node', replicas: 3 });
    // Position offset applied
    expect(node.position.x).toBe(40);
    expect(node.position.y).toBe(50);
    expect(node.position.width).toBe(100);
    expect(node.position.height).toBe(50);
  });

  it('preserves edge label and protocol', () => {
    const payload: ClipboardPayload = {
      nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })],
      edges: [
        makeEdge({
          from: { node: 'n1' },
          to: { node: 'n2' },
          label: 'my label',
          protocol: 'grpc',
        }),
      ],
      sourceCanvasId: 'root',
    };

    const { edges } = deserializeForPaste(payload);
    expect(edges[0].label).toBe('my label');
    expect(edges[0].protocol).toBe('grpc');
  });
});

// =====================================================================
// generateNodeId
// =====================================================================

describe('generateNodeId', () => {
  it('produces IDs matching the project convention', () => {
    const id = generateNodeId();
    expect(id).toMatch(/^node-[a-f0-9]{8}$/);
  });

  it('produces unique IDs', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateNodeId()));
    expect(ids.size).toBe(100);
  });
});

describe('unknown keys', () => {
  it('paste clones keep unknown keys', () => {
    const node = { ...makeNode({ id: 'n1', position: { x: 0, y: 0, 'x-extra': 2 } as never }), 'x-extra': { keep: true } };
    const canvas = makeCanvas({ nodes: [node] });
    const payload = serializeSelection(canvas, new Set(['n1']), 'root')!;
    const { nodes } = deserializeForPaste(payload);
    expect((nodes[0] as Record<string, unknown>)['x-extra']).toEqual({ keep: true });
    expect((nodes[0].position as Record<string, unknown>)['x-extra']).toBe(2);
  });
});

describe('copied zones', () => {
  const dmz = makeNode({ id: 'dmz', type: 'zone/network', trust: 'dmz', contains: ['web', 'api', 'db'] });
  const paste = (...nodes: Node[]) => deserializeForPaste({ nodes, edges: [], sourceCanvasId: 'root' });

  it('a zone copied with some members keeps only those, at their new ids, in list order', () => {
    const { nodes, idMap } = paste(makeNode({ id: 'api' }), dmz, makeNode({ id: 'web' }));
    expect(nodes[1].contains).toEqual([idMap.get('web'), idMap.get('api')]);
    expect(nodes[1].trust).toBe('dmz');
  });
  it('a zone copied alone is an empty zone and keeps trust', () => {
    const { nodes } = paste(dmz);
    expect(nodes[0].contains).toEqual([]);
    expect(nodes[0]).toMatchObject({ type: 'zone/network', trust: 'dmz' });
  });
  it('a zone of a custom type copied alone is still a zone', () => {
    const { nodes } = paste(makeNode({ id: 'team', type: 'acme/team', contains: ['web'] }));
    expect(nodes[0].contains).toEqual([]);
    expect(isZoneNode(nodes[0])).toBe(true);
  });
  it('a node with no contains gets none', () => {
    expect(paste(makeNode({ id: 'web' })).nodes[0]).not.toHaveProperty('contains');
  });
  it('the payload keeps the original list', () => {
    paste(dmz);
    expect(dmz.contains).toEqual(['web', 'api', 'db']);
  });
});
