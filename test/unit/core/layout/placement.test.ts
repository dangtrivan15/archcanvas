import { describe, it, expect } from 'vitest';
import { computeLayout } from '@/core/layout/elk';
import { framedGroupIds, gridPlacement, placeUnpositioned, placementKey } from '@/core/layout/placement';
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
  it('a canvas without zones keeps the key it had before zones were frames', () => {
    const mixed = makeCanvas(['a', { id: 'b', x: 0, y: 0 }], [['a', 'b']]);
    expect(placementKey({ canvas: mixed })).toBe(
      '{"mode":"mixed","nodes":[["a",200,100]],"edges":[],"ghostNodes":[],"ghostEdges":[],"anchor":[0,220]}',
    );
    expect(placementKey({ canvas: makeCanvas(['a', 'b']) })).toBe(
      '{"mode":"full","nodes":[["a",200,100],["b",200,100]],"edges":[],"ghostNodes":[],"ghostEdges":[],"anchor":null}',
    );
  });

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

describe('zones', () => {
  // At the 200×100 default, a and b span (0,0)–(500,100).
  const a = { id: 'a', x: 0, y: 0 };
  const b = { id: 'b', x: 300, y: 0 };
  const z = (...m: string[]) => [{ id: 'z', members: m }];

  it("a positionless member lands right of its zone's members; a non-member goes to the block", async () => {
    const placed = await placeUnpositioned({ canvas: makeCanvas(['z', a, b, 'n', 'm']), groups: z('a', 'b', 'n') });
    expect(placed.get('n')).toEqual({ x: 580, y: 0 });
    expect(placed.get('m')).toEqual({ x: 0, y: 220 });
    expect(placed.has('z')).toBe(false);
  });

  it('two such members land together', async () => {
    const placed = await placeUnpositioned({
      canvas: makeCanvas(['z', a, b, 'n1', 'n2']),
      groups: z('a', 'b', 'n1', 'n2'),
    });
    expect(placed.get('n1')).toEqual({ x: 580, y: 0 });
    expect(placed.get('n2')).toEqual({ x: 860, y: 0 });
  });

  it('goes below when the right is taken', async () => {
    const placed = await placeUnpositioned({
      canvas: makeCanvas(['z', a, b, { id: 'q', x: 600, y: 0 }, 'n']),
      groups: z('a', 'b', 'n'),
    });
    expect(placed.get('n')).toEqual({ x: 0, y: 180 });
  });

  it('slides right past whatever blocks both spots', async () => {
    const placed = await placeUnpositioned({
      canvas: makeCanvas(['z', a, b, { id: 'q', x: 600, y: 0 }, { id: 'r', x: 0, y: 200 }, 'n']),
      groups: z('a', 'b', 'n'),
    });
    expect(placed.get('n')).toEqual({ x: 880, y: 0 });
  });

  it('a member of a nested zone without positioned members goes beside the enclosing zone', async () => {
    const placed = await placeUnpositioned({
      canvas: makeCanvas(['z1', 'z2', a, 'n']),
      groups: [{ id: 'z1', members: ['a'] }, { id: 'z2', members: ['n'], parent: 'z1' }],
    });
    expect(placed.get('n')).toEqual({ x: 280, y: 0 });
    expect(placed.has('z1')).toBe(false);
    expect(placed.has('z2')).toBe(false);
  });

  it('a zone is framed when anything on the canvas is laid out in it, a member zone included', () => {
    const groups = [{ id: 'z1', members: ['x'] }, { id: 'z2', members: ['a'], parent: 'z1' }, { id: 'z3', members: [] }];
    expect(framedGroupIds(groups, new Set(['z1', 'z2', 'z3', 'a', 'x']))).toEqual(new Set(['z1', 'z2']));
    expect(framedGroupIds(groups, new Set(['z1', 'z2', 'z3']))).toEqual(new Set(['z1']));
  });

  it('a zone with members needs no position', () => {
    expect(placementKey({ canvas: makeCanvas(['z', a, b]), groups: z('a', 'b') })).toBeNull();
  });

  it('the key changes when contains changes', () => {
    const mixed = makeCanvas(['z', a, 'n']);
    expect(placementKey({ canvas: mixed, groups: z('a') })).not.toBe(placementKey({ canvas: mixed, groups: z('a', 'n') }));
    const full = makeCanvas(['z', 'a', 'b']);
    expect(placementKey({ canvas: full, groups: z('a') })).not.toBe(placementKey({ canvas: full, groups: z('a', 'b') }));
  });

  it('full mode lays the compound graph out', async () => {
    const canvas = makeCanvas(['out', 'z', 'a', 'b'], [['out', 'a']]);
    const groups = z('a', 'b');
    const expected = await computeLayout(canvas, { groups });
    const placed = await placeUnpositioned({ canvas, groups });
    expect([...placed.keys()].sort()).toEqual(['a', 'b', 'out']);
    for (const id of ['a', 'b', 'out']) {
      const p = expected.positions.get(id)!;
      expect(placed.get(id), id).toEqual({ x: Math.round(p.x), y: Math.round(p.y) });
    }
  });

  it('the block lays a positionless empty zone out inside its parent, at its frame size', async () => {
    const canvas = makeCanvas(['y', 'e', 'm', { id: 'p', x: 0, y: 0 }]);
    const groups = [{ id: 'y', members: ['m'] }, { id: 'e', members: [], parent: 'y' }];
    const placed = await placeUnpositioned({ canvas, groups });
    expect([...placed.keys()].sort()).toEqual(['e', 'm']);
    // The block is ELK's compound layout of y round m and e, moved as one piece.
    const alone = (await computeLayout(makeCanvas(['y', 'e', 'm']), { groups })).positions;
    const e = placed.get('e')!;
    const m = placed.get('m')!;
    expect(Math.abs(e.x - m.x - (alone.get('e')!.x - alone.get('m')!.x))).toBeLessThanOrEqual(1);
    expect(Math.abs(e.y - m.y - (alone.get('e')!.y - alone.get('m')!.y))).toBeLessThanOrEqual(1);
  });

  it('a zone the frame model draws round members laid out in another zone is never placed nor laid out', async () => {
    // c is listed by z1 and z2, neither inside the other, so it is laid out in z1 alone and z2 holds nothing ELK lays out.
    const groups = [{ id: 'z1', members: ['c'] }, { id: 'z2', members: [] }];
    const c = { id: 'c', x: 0, y: 0 };
    const canvas = makeCanvas(['z1', 'z2', c, 'n'], [['n', 'z2']]);
    const framed = ['z1', 'z2'];
    // Judged by the groups alone, z2 is an empty zone and gets a block spot, which the next write would pin.
    expect((await placeUnpositioned({ canvas, groups })).has('z2')).toBe(true);

    expect([...(await placeUnpositioned({ canvas, groups, framed })).keys()]).toEqual(['n']);
    expect([...gridPlacement({ canvas, groups, framed }).keys()]).toEqual(['n']);
    // What ELK sees is the canvas without it.
    expect(placementKey({ canvas, groups, framed })).toBe(
      placementKey({ canvas: makeCanvas(['z1', c, 'n']), groups: [groups[0]] }),
    );

    const full = makeCanvas(['z1', 'z2', 'c', 'n'], [['n', 'z2'], ['n', 'c']]);
    expect([...(await placeUnpositioned({ canvas: full, groups, framed })).keys()].sort()).toEqual(['c', 'n']);
    expect(placementKey({ canvas: full, groups, framed })).toBe(
      placementKey({ canvas: makeCanvas(['z1', 'c', 'n'], [['n', 'c']]), groups: [groups[0]] }),
    );
  });

  it('the grid fallback follows the same split', () => {
    const placed = gridPlacement({ canvas: makeCanvas(['z', a, b, 'n', 'm']), groups: z('a', 'b', 'n') });
    expect(placed.get('n')).toEqual({ x: 580, y: 0 });
    expect(placed.get('m')).toEqual({ x: 0, y: 220 });
    expect(placed.has('z')).toBe(false);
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
