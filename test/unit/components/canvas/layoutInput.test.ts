import { describe, it, expect } from 'vitest';
import { buildLayoutInput, framedZonesOf, layoutGroupsOf } from '@/components/canvas/layoutInput';
import { frameModelOf } from '../../core/frames/frameModelFixture';
import { placeUnpositioned } from '@/core/layout/placement';
import type { FrameModel, FrameZone } from '@/core/frames/types';
import type { Canvas } from '@/types';

const canvas: Canvas = {
  nodes: [
    { id: 'a', type: 'compute/service' },
    { id: 'b', type: 'compute/service' },
  ],
  edges: [
    { from: { node: 'a' }, to: { node: 'b' } },
    { from: { node: 'a' }, to: { node: 'gone' } },
    { from: { node: 'missing' }, to: { node: 'b' } },
  ],
} as Canvas;

describe('buildLayoutInput', () => {
  it('drops edges whose endpoint is not a node of the canvas', () => {
    const input = buildLayoutInput(canvas, '__root__', [{}], []);
    expect(input.canvas.edges).toEqual([{ from: { node: 'a' }, to: { node: 'b' } }]);
  });

  it('keeps edges to nodes the canvas holds, including collapsed cross-scope ones', () => {
    const withRef = {
      nodes: [{ id: 'a', type: 'compute/service' }, { id: 'sub', ref: 'sub' }],
      edges: [{ from: { node: 'a' }, to: { node: '@sub/inner' } }],
    } as Canvas;
    const input = buildLayoutInput(withRef, '__root__', [{}], []);
    expect(input.canvas.edges).toHaveLength(1);
    expect(input.canvas.edges![0].to.node).toBe('sub');
  });

  it('places a canvas with a dangling edge through ELK instead of rejecting', async () => {
    const input = buildLayoutInput(canvas, '__root__', [{}], []);
    const positions = await placeUnpositioned(input);
    expect([...positions.keys()].sort()).toEqual(['a', 'b']);
  });

  it('buildLayoutInput keeps only groups and members on the canvas', () => {
    const zoned = { nodes: [{ id: 'z', type: 'zone/network' }, { id: 'a', type: 'compute/service' }] } as Canvas;
    const input = buildLayoutInput(zoned, '__root__', [{}], [], [
      { id: 'z', members: ['a', 'gone'], parent: 'nope' },
      { id: 'other', members: ['a'] },
    ]);
    expect(input.groups).toEqual([{ id: 'z', members: ['a'] }]);
    expect(Object.keys(input.groups![0])).toEqual(['id', 'members']);
    expect(buildLayoutInput(zoned, '__root__', [{}], []).groups).toBeUndefined();
    expect('groups' in buildLayoutInput(zoned, '__root__', [{}], [], [])).toBe(false);
  });

  it('carries the zones drawn round members that are on the canvas, and nothing when there are none', () => {
    const zoned = { nodes: [{ id: 'z', type: 'zone/network' }, { id: 'a', type: 'compute/service' }] } as Canvas;
    expect(buildLayoutInput(zoned, '__root__', [{}], [], [], ['z', 'gone']).framed).toEqual(['z']);
    expect('framed' in buildLayoutInput(zoned, '__root__', [{}], [], [], [])).toBe(false);
    expect('framed' in buildLayoutInput(zoned, '__root__', [{}], [], [], ['gone'])).toBe(false);
  });
});

describe('framedZonesOf', () => {
  it('every frame zone with members, in the model', () => {
    const model = frameModelOf({ z1: { members: ['c'] }, z2: { members: ['c'] }, e: { members: [] } }, ['c']);
    expect(framedZonesOf(model)).toEqual(['z1', 'z2']);
    expect(framedZonesOf(undefined)).toEqual([]);
  });

  it('with a member test, only zones that have a passing member', () => {
    const model = frameModelOf({ z1: { members: ['base'] }, z2: { members: ['own'] }, e: { members: [] } }, ['base', 'own']);
    expect(framedZonesOf(model, (id) => id === 'base')).toEqual(['z1']);
  });
});

describe('layoutAddedNodes', () => {
  const pos = (x: number, y: number) => ({ x, y });
  const base = {
    nodes: [
      { id: 'b1', type: 'compute/service', position: pos(0, 0) },
      { id: 'b2', type: 'compute/service' },
    ],
    edges: [],
  } as unknown as Canvas;
  const combined = {
    canvas: {
      nodes: [
        { id: 'b1', type: 'compute/service', position: pos(0, 0) },
        { id: 'b2', type: 'compute/service' },
        { id: 'a1', type: 'compute/service', position: pos(5000, 5000) },
        { id: 'a2', type: 'compute/service' },
      ],
      edges: [],
    },
    provenance: {
      nodes: new Map([
        ['b1', { origin: 'base' }], ['b2', { origin: 'base' }],
        ['a1', { origin: 'added' }], ['a2', { origin: 'added' }],
      ]),
      edges: new Map(), entities: new Map(),
    },
    issues: [], diff: { nodes: new Map(), edges: new Map() },
  } as never;

  it('positions added nodes only, below every base node, ignoring their old positions', async () => {
    const { layoutAddedNodes } = await import('@/components/canvas/layoutInput');
    const out = await layoutAddedNodes(combined, base, '__root__', [{}], []);
    expect([...out.keys()].sort()).toEqual(['a1', 'a2']);
    const b2 = (await placeUnpositioned(buildLayoutInput(base, '__root__', [{}], []))).get('b2')!;
    for (const p of out.values()) expect(p.y).toBeGreaterThan(Math.max(0, b2.y));
  });

  it('places an added member of a base zone beside its base members', async () => {
    const { layoutAddedNodes } = await import('@/components/canvas/layoutInput');
    const c = {
      canvas: {
        nodes: [
          { id: 'bz', type: 'zone/network', contains: ['b1', 'a2'] },
          { id: 'b1', type: 'compute/service', position: pos(0, 0) },
          { id: 'a1', type: 'compute/service', position: pos(5000, 5000) },
          { id: 'a2', type: 'compute/service' },
        ],
        edges: [],
      },
      provenance: {
        nodes: new Map([
          ['bz', { origin: 'base' }], ['b1', { origin: 'base' }],
          ['a1', { origin: 'added' }], ['a2', { origin: 'added' }],
        ]),
        edges: new Map(), entities: new Map(),
      },
      issues: [], diff: { nodes: new Map(), edges: new Map() },
    } as never;
    const out = await layoutAddedNodes(c, undefined, '__root__', [{}], [], [{ id: 'bz', members: ['b1', 'a2'] }]);
    expect(Object.fromEntries(out)).toEqual({ a1: { x: 0, y: 220 }, a2: { x: 280, y: 0 } });
  });
});

describe('Auto Layout keeps the size of an added node', () => {
  const sized = {
    canvas: {
      nodes: [
        { id: 'big', type: 'compute/service', position: { x: 5000, y: 5000, width: 900, height: 300 } },
        { id: 'next', type: 'compute/service' },
      ],
      edges: [{ from: { node: 'big' }, to: { node: 'next' } }],
    },
    provenance: { nodes: new Map([['big', { origin: 'added' }], ['next', { origin: 'added' }]]), edges: new Map(), entities: new Map() },
    issues: [], diff: { nodes: new Map(), edges: new Map() },
  } as never;

  it('drops only x and y', async () => {
    const { layoutView } = await import('@/components/canvas/layoutInput');
    const big = layoutView(sized, undefined, true).nodes!.find((n) => n.id === 'big')!;
    expect(big.position).toEqual({ width: 900, height: 300 });
  });

  it('lays the node out at its own size', async () => {
    const { layoutAddedNodes } = await import('@/components/canvas/layoutInput');
    const out = await layoutAddedNodes(sized, undefined, '__root__', [{}], []);
    expect(out.get('next')!.x - out.get('big')!.x).toBeGreaterThanOrEqual(900);
  });
});

describe('layoutAddedEntries (the view shown before the base is ready)', () => {
  const pos = (x: number, y: number) => ({ x, y });
  const canvas = {
    nodes: [
      { id: 'b1', position: pos(0, 0) },
      { id: 'b2' },
      { id: 'a1', type: 'compute/service', add: true, position: pos(5000, 5000) },
      { id: 'a2', type: 'compute/service', add: true },
    ],
    edges: [],
  } as unknown as Canvas;
  const isBase = (n: { add?: boolean }) => n.add !== true;

  it('positions the added entries only, below every base entry as drawn', async () => {
    const { layoutAddedEntries } = await import('@/components/canvas/layoutInput');
    const drawn = new Map([['b2', pos(0, 400)]]);
    const out = await layoutAddedEntries(canvas, isBase, drawn, '__root__', [{}], []);
    expect([...out.keys()].sort()).toEqual(['a1', 'a2']);
    for (const p of out.values()) expect(p.y).toBeGreaterThan(400);
  });
});

describe('layoutGroupsOf', () => {
  const zone = (id: string, members: string[], depth: number, parent?: string): FrameZone =>
    ({ id, displayName: id, members, depth, parent, setsTrust: false });
  const model: FrameModel = {
    frames: new Map([
      ['z1', zone('z1', ['a', 'z2', 'x', 'k'], 0)],
      ['z2', zone('z2', ['b', 'x'], 1, 'z1')],
      ['z3', zone('z3', ['k', 'c'], 0)],
    ]),
    order: ['z2', 'z1', 'z3'],
    memberOf: new Map([['a', ['z1']], ['z2', ['z1']], ['x', ['z1', 'z2']], ['k', ['z1', 'z3']], ['b', ['z2']], ['c', ['z3']]]),
    conflicts: new Set(['k']),
  };

  it('is empty without a frame model', () => {
    expect(layoutGroupsOf(undefined)).toEqual([]);
  });

  it('lists each node once, in its innermost zone, a conflict under its first, nesting only through parent', () => {
    expect(layoutGroupsOf(model)).toEqual([
      { id: 'z1', members: ['a', 'k'] },
      { id: 'z2', members: ['b', 'x'], parent: 'z1' },
      { id: 'z3', members: ['c'] },
    ]);
  });

  it('puts a conflict node under its first zone even when a later one is deeper', () => {
    const deeper: FrameModel = {
      frames: new Map([
        ['z3', zone('z3', ['k'], 0)],
        ['z1', zone('z1', ['z2'], 0)],
        ['z2', zone('z2', ['k'], 1, 'z1')],
      ]),
      order: ['z2', 'z3', 'z1'],
      memberOf: new Map([['k', ['z3', 'z2']], ['z2', ['z1']]]),
      conflicts: new Set(['k']),
    };
    expect(layoutGroupsOf(deeper)).toEqual([
      { id: 'z3', members: ['k'] },
      { id: 'z1', members: [] },
      { id: 'z2', members: [], parent: 'z1' },
    ]);
  });
});
