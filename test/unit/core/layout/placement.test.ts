import { describe, it, expect } from 'vitest';
import { computeLayout } from '@/core/layout/elk';
import { gridPlacement, placeUnpositioned, placementKey } from '@/core/layout/placement';
import type { Canvas } from '@/types';

type NodeSpec = string | { id: string; x: number; y: number; width?: number; height?: number };

function makeCanvas(nodes: NodeSpec[], edges: Array<[string, string]> = []): Canvas {
  return {
    nodes: nodes.map((n) =>
      typeof n === 'string'
        ? { id: n, type: 'service' }
        : {
            id: n.id,
            type: 'service',
            position: { x: n.x, y: n.y, width: n.width, height: n.height },
          },
    ),
    edges: edges.map(([from, to]) => ({ from: { node: from }, to: { node: to } })),
  };
}

describe('placementKey', () => {
  it('returns null when every node has a position', () => {
    const canvas = makeCanvas([{ id: 'a', x: 0, y: 0 }]);
    expect(placementKey({ canvas })).toBeNull();
  });

  it('differs with and without ghost nodes (full mode includes ghosts)', () => {
    const canvas = makeCanvas(['a', 'b'], [['a', 'b']]);
    const withGhost = placementKey({
      canvas,
      ghostNodes: [{ id: '__ghost__x' }],
      ghostEdges: [{ source: '__ghost__x', target: 'a' }],
    });
    expect(withGhost).not.toBeNull();
    expect(withGhost).not.toBe(placementKey({ canvas }));
  });

  it('ignores edges to positioned nodes in mixed mode', () => {
    const base = makeCanvas([{ id: 'p', x: 10, y: 10 }, 'n1', 'n2'], [['n1', 'n2']]);
    const withEdge = makeCanvas([{ id: 'p', x: 10, y: 10 }, 'n1', 'n2'], [['n1', 'n2'], ['p', 'n1']]);
    expect(placementKey({ canvas: withEdge })).toBe(placementKey({ canvas: base }));
  });

  it('ignores displayName and args', () => {
    const a = makeCanvas(['a', 'b']);
    const b = makeCanvas(['a', 'b']);
    Object.assign(b.nodes![0], { displayName: 'Renamed', args: { k: 1 } });
    expect(placementKey({ canvas: b })).toBe(placementKey({ canvas: a }));
  });
});

describe('placeUnpositioned', () => {
  it('full mode returns the same rounded positions as computeLayout', async () => {
    const canvas = makeCanvas(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
    const expected = await computeLayout(canvas);
    const placed = await placeUnpositioned({ canvas });
    expect([...placed.keys()].sort()).toEqual(['a', 'b', 'c']);
    for (const [id, p] of expected.positions) {
      expect(placed.get(id)).toEqual({ x: Math.round(p.x), y: Math.round(p.y) });
    }
  });

  it('full mode lays out ghosts but does not return them', async () => {
    const canvas = makeCanvas(['a']);
    const ghostNodes = [{ id: '__ghost__g' }];
    const ghostEdges = [{ source: '__ghost__g', target: 'a' }];
    const expected = await computeLayout(canvas, { ghostNodes, ghostEdges });
    const placed = await placeUnpositioned({ canvas, ghostNodes, ghostEdges });
    expect([...placed.keys()]).toEqual(['a']);
    expect(placed.get('a')).toEqual({
      x: Math.round(expected.positions.get('a')!.x),
      y: Math.round(expected.positions.get('a')!.y),
    });
  });

  it('mixed mode places the block below the positioned nodes', async () => {
    const canvas = makeCanvas(
      [{ id: 'a', x: 100, y: 50 }, { id: 'b', x: 400, y: 300 }, 'n1', 'n2'],
      [['n1', 'n2']],
    );
    const placed = await placeUnpositioned({ canvas });
    expect([...placed.keys()].sort()).toEqual(['n1', 'n2']);
    const xs = [...placed.values()].map((p) => p.x);
    const ys = [...placed.values()].map((p) => p.y);
    expect(Math.min(...xs)).toBe(100);
    expect(Math.min(...ys)).toBe(520);
  });

  it('positions are integers without width or height', async () => {
    const placed = await placeUnpositioned({ canvas: makeCanvas(['a', 'b', 'c'], [['a', 'b']]) });
    for (const p of placed.values()) {
      expect(Object.keys(p).sort()).toEqual(['x', 'y']);
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
  });

  it('is deterministic', async () => {
    const input = { canvas: makeCanvas(['a', 'b', 'c', 'd'], [['a', 'b'], ['a', 'c'], ['c', 'd']]) };
    expect(await placeUnpositioned(input)).toEqual(await placeUnpositioned(input));
  });
});

describe('gridPlacement', () => {
  it('lays out ceil(sqrt(n)) columns at 280x180', () => {
    const placed = gridPlacement({ canvas: makeCanvas(['a', 'b', 'c', 'd', 'e']) });
    const ps = [...placed.values()];
    expect(new Set(ps.map((p) => p.x))).toEqual(new Set([0, 280, 560]));
    expect(new Set(ps.map((p) => p.y))).toEqual(new Set([0, 180]));
  });

  it('uses the mixed-mode anchor', () => {
    const canvas = makeCanvas([{ id: 'p', x: 100, y: 50 }, 'n1']);
    expect(gridPlacement({ canvas }).get('n1')).toEqual({ x: 100, y: 270 });
  });
});
