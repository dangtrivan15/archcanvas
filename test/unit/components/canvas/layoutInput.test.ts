import { describe, it, expect } from 'vitest';
import { buildLayoutInput } from '@/components/canvas/layoutInput';
import { placeUnpositioned } from '@/core/layout/placement';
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
