import { describe, it, expect } from 'vitest';
import { computeLayout, type LayoutGroup, type LayoutResult } from '@/core/layout/elk';
import type { Canvas } from '@/types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeCanvas(
  nodeIds: string[],
  edges: Array<{ from: string; to: string }> = [],
): Canvas {
  return {
    nodes: nodeIds.map((id) => ({ id, type: 'service' })),
    edges: edges.map((e) => ({ from: { node: e.from }, to: { node: e.to } })),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('computeLayout', () => {
  it('returns positions for all nodes in a simple graph', async () => {
    const canvas = makeCanvas(['a', 'b', 'c'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ]);

    const result = await computeLayout(canvas);

    expect(result.positions.size).toBe(3);
    expect(result.positions.has('a')).toBe(true);
    expect(result.positions.has('b')).toBe(true);
    expect(result.positions.has('c')).toBe(true);
  });

  it('returns valid x/y numbers for each node', async () => {
    const canvas = makeCanvas(['x', 'y'], [{ from: 'x', to: 'y' }]);

    const result = await computeLayout(canvas);

    for (const pos of result.positions.values()) {
      expect(typeof pos.x).toBe('number');
      expect(typeof pos.y).toBe('number');
    }
  });

  it('respects horizontal direction option', async () => {
    const canvas = makeCanvas(['a', 'b', 'c'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ]);

    const result = await computeLayout(canvas, { direction: 'horizontal' });

    // In a layered horizontal layout, nodes on separate layers have increasing x
    const posA = result.positions.get('a')!;
    const posB = result.positions.get('b')!;
    const posC = result.positions.get('c')!;

    expect(posA.x).toBeLessThan(posB.x);
    expect(posB.x).toBeLessThan(posC.x);
  });

  it('respects vertical direction option', async () => {
    const canvas = makeCanvas(['a', 'b', 'c'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ]);

    const result = await computeLayout(canvas, { direction: 'vertical' });

    // In a layered vertical layout, nodes on separate layers have increasing y
    const posA = result.positions.get('a')!;
    const posB = result.positions.get('b')!;
    const posC = result.positions.get('c')!;

    expect(posA.y).toBeLessThan(posB.y);
    expect(posB.y).toBeLessThan(posC.y);
  });

  it('handles empty canvas (no nodes)', async () => {
    const canvas = makeCanvas([]);

    const result = await computeLayout(canvas);

    expect(result.positions.size).toBe(0);
  });

  it('handles canvas with no edges', async () => {
    const canvas = makeCanvas(['a', 'b', 'c']);

    const result = await computeLayout(canvas);

    expect(result.positions.size).toBe(3);
  });

  it('positions do not overlap (bounding boxes are disjoint)', async () => {
    const canvas = makeCanvas(['a', 'b', 'c', 'd'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'd' },
    ]);

    const result = await computeLayout(canvas);

    const DEFAULT_W = 200;
    const DEFAULT_H = 100;

    const positions = [...result.positions.entries()].map(([id, pos]) => ({
      id,
      x: pos.x,
      y: pos.y,
      w: DEFAULT_W,
      h: DEFAULT_H,
    }));

    for (let i = 0; i < positions.length; i++) {
      for (let j = i + 1; j < positions.length; j++) {
        const a = positions[i];
        const b = positions[j];
        const overlapsX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapsY = a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlapsX && overlapsY, `${a.id} and ${b.id} overlap`).toBe(false);
      }
    }
  });

  it('returns edgeRoutes with correct keys for edges', async () => {
    const canvas = makeCanvas(['a', 'b', 'c'], [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ]);
    const result = await computeLayout(canvas);
    expect(result.edgeRoutes.size).toBe(2);
    expect(result.edgeRoutes.has('a->b')).toBe(true);
    expect(result.edgeRoutes.has('b->c')).toBe(true);
  });

  it('edgeRoutes contain non-empty point arrays', async () => {
    const canvas = makeCanvas(['a', 'b'], [{ from: 'a', to: 'b' }]);
    const result = await computeLayout(canvas);
    const route = result.edgeRoutes.get('a->b');
    expect(route).toBeDefined();
    expect(route!.points.length).toBeGreaterThanOrEqual(2);
    for (const pt of route!.points) {
      expect(typeof pt.x).toBe('number');
      expect(typeof pt.y).toBe('number');
    }
  });

  it('returns empty edgeRoutes when canvas has no edges', async () => {
    const canvas = makeCanvas(['a', 'b']);
    const result = await computeLayout(canvas);
    expect(result.edgeRoutes.size).toBe(0);
  });
});

describe('computeLayout with groups', () => {
  type B = { x: number; y: number; w: number; h: number };
  const boxOf = (r: LayoutResult, id: string): B => ({ ...r.positions.get(id)!, w: 200, h: 100 });
  /** The frame the app draws (Task 2's rule): member boxes and nested frames, plus 24 sides/bottom, 36 top. */
  function frameOf(r: LayoutResult, groups: LayoutGroup[], id: string): B {
    const bs = [...groups.find((g) => g.id === id)!.members.map((m) => boxOf(r, m)),
      ...groups.filter((g) => g.parent === id).map((g) => frameOf(r, groups, g.id))];
    const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
    const x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h));
    return { x: x - 24, y: y - 36, w: x1 - x + 48, h: y1 - y + 60 };
  }
  const overlaps = (a: B, b: B) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const within = (a: B, b: B) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

  it('lays each zone around its members, nested zones nested, with no non-member inside a frame', async () => {
    const canvas = makeCanvas(['out1', 'z1', 'a', 'b', 'z3', 'd', 'z2', 'c', 'out2'], [{ from: 'out1', to: 'a' },
      { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'out2', to: 'd' }, { from: 'c', to: 'out2' }]);
    const groups = [{ id: 'z1', members: ['a', 'b'] }, { id: 'z3', members: ['d'], parent: 'z1' }, { id: 'z2', members: ['c'] }];
    const r = await computeLayout(canvas, { groups });
    expect([...r.positions.keys()].sort()).toEqual(['a', 'b', 'c', 'd', 'out1', 'out2']); // a zone with members gets none
    const deep: Record<string, string[]> = { z1: ['a', 'b', 'd'], z2: ['c'], z3: ['d'] };
    for (const [z, mine] of Object.entries(deep)) for (const id of ['out1', 'out2', 'a', 'b', 'c', 'd'])
      expect(overlaps(boxOf(r, id), frameOf(r, groups, z)), `${id} vs ${z}`).toBe(mine.includes(id));
    expect(within(frameOf(r, groups, 'z3'), frameOf(r, groups, 'z1'))).toBe(true);
    expect(overlaps(frameOf(r, groups, 'z1'), frameOf(r, groups, 'z2'))).toBe(false);
  });

  it('returns absolute positions through two levels of nesting', async () => {
    const canvas = makeCanvas(['out', 'z1', 'z2', 'c'], [{ from: 'out', to: 'c' }]);
    const groups = [{ id: 'z1', members: [] }, { id: 'z2', members: ['c'], parent: 'z1' }];
    const r = await computeLayout(canvas, { groups });
    // ELK puts z1 at (402,12), z2 at (34,36) inside it and c at (24,36) inside z2.
    expect(r.positions.get('out')).toMatchObject({ x: 12, y: 84 });
    expect(r.positions.get('c')).toMatchObject({ x: 460, y: 84 });
  });

  it('lays out edges between a zone and its own members (review focus 2)', async () => {
    const canvas = makeCanvas(['gw', 'api', 'svc', 'out'], [{ from: 'gw', to: 'api' }, { from: 'svc', to: 'gw' },
      { from: 'gw', to: 'out' }, { from: 'api', to: 'svc' }]);
    const groups = [{ id: 'gw', members: ['api', 'svc'] }];
    const r = await computeLayout(canvas, { groups });
    expect([...r.positions.keys()].sort()).toEqual(['api', 'out', 'svc']);
    expect(overlaps(boxOf(r, 'out'), frameOf(r, groups, 'gw'))).toBe(false);
  });

  it('lays out as if an edge between a zone and anything inside it were not there', async () => {
    const ids = ['gw', 'inner', 'api', 'svc', 'out'];
    const groups = [{ id: 'gw', members: ['api'] }, { id: 'inner', members: ['svc'], parent: 'gw' }];
    const own = makeCanvas(ids, [{ from: 'svc', to: 'gw' }, { from: 'gw', to: 'out' }, { from: 'api', to: 'svc' },
      { from: 'inner', to: 'gw' }, { from: 'gw', to: 'api' }]);
    const plain = makeCanvas(ids, [{ from: 'gw', to: 'out' }, { from: 'api', to: 'svc' }]);
    expect((await computeLayout(own, { groups })).positions).toEqual((await computeLayout(plain, { groups })).positions);
  });

  it('returns edge routes in absolute coordinates', async () => {
    const canvas = makeCanvas(['o', 'z', 'a', 'b'], [{ from: 'o', to: 'a' }, { from: 'a', to: 'b' }]);
    const r = await computeLayout(canvas, { groups: [{ id: 'z', members: ['a', 'b'] }] });
    // Inside z the route leaves a's right side and ends on b's left side.
    const [start, end] = [r.edgeRoutes.get('a->b')!.points[0], r.edgeRoutes.get('a->b')!.points.at(-1)!];
    const a = boxOf(r, 'a'), b = boxOf(r, 'b');
    expect(start.x).toBe(a.x + a.w);
    expect(start.y).toBeGreaterThan(a.y);
    expect(start.y).toBeLessThan(a.y + a.h);
    expect(end.x).toBe(b.x);
  });

  it('places a zone without members as a 240×140 leaf', async () => {
    const canvas = makeCanvas(['a', 'empty'], [{ from: 'a', to: 'empty' }]);
    const r = await computeLayout(canvas, { groups: [{ id: 'empty', members: [] }] });
    expect(r.positions.get('a')).toMatchObject({ x: 12, y: 32 }); // centred on a 140-high neighbour
    expect(r.positions.get('empty')).toMatchObject({ x: 392, y: 12 });
  });

  it('gives a member at least its measured size', async () => {
    const canvas = makeCanvas(['z', 'a', 'b'], [{ from: 'a', to: 'b' }]);
    const r = await computeLayout(canvas, {
      groups: [{ id: 'z', members: ['a'] }],
      sizes: new Map([['a', { width: 600, height: 40 }]]),
    });
    expect(r.positions.get('b')!.x - r.positions.get('a')!.x).toBeGreaterThanOrEqual(624);
  });

  it('lays out groups whose parents form a cycle at the top level', async () => {
    const canvas = makeCanvas(['z1', 'z2', 'a', 'b']);
    const r = await computeLayout(canvas, {
      groups: [{ id: 'z1', members: ['a'], parent: 'z2' }, { id: 'z2', members: ['b'], parent: 'z1' }],
    });
    expect([...r.positions.keys()].sort()).toEqual(['a', 'b']);
  });

  it('without groups returns what it returned before zones', async () => {
    const canvas = makeCanvas(['a', 'b', 'c', 'd'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'd' }]);
    const ghosts = { ghostNodes: [{ id: '__ghost__g' }], ghostEdges: [{ source: '__ghost__g', target: 'a' }] };
    const r = await computeLayout(canvas, ghosts);
    expect(Object.fromEntries([...r.positions].map(([id, p]) => [id, [p.x, p.y]])))
      .toEqual({ a: [342, 29], b: [722, 192], c: [1102, 192], d: [722, 12], __ghost__g: [12, 59] }); // main at 8b7240b
    expect(await computeLayout(canvas, { ...ghosts, groups: [] })).toEqual(r);
  });
});
