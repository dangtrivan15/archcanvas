import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Node as RFNode } from '@xyflow/react';
import type { FrameModel, FrameZone, Size } from '@/core/frames/types';
import type { CanvasNodeData } from '@/components/canvas/types';

vi.mock('@/core/frames/push', async (orig) => {
  const actual = await orig<typeof import('@/core/frames/push')>();
  return { ...actual, resolvePushes: vi.fn(actual.resolvePushes) };
});

import { resolvePushes } from '@/core/frames/push';
import { layoutFrames } from '@/components/canvas/mapCanvasData';

const z = (id: string, members: string[], more: Partial<FrameZone> = {}): FrameZone => ({
  id, displayName: id, members, depth: 0, setsTrust: false, ...more,
});
const model = (members: string[] = ['a', 'b']): FrameModel => ({
  frames: new Map([['zone', z('zone', members)]]),
  order: ['zone'],
  memberOf: new Map(members.map((m) => [m, ['zone']])),
  conflicts: new Set(),
});
const node = (id: string, x: number, y: number): RFNode<CanvasNodeData> =>
  ({ id, position: { x, y }, data: {} }) as RFNode<CanvasNodeData>;
// Fresh objects on every call, as the renderer builds them.
const nodes = (over: Record<string, [number, number]> = {}) =>
  [node('zone', 0, 0), node('a', 100, 100), node('b', 300, 100), node('s', 150, 120)].map((n) =>
    over[n.id] ? node(n.id, ...over[n.id]) : n,
  );
const sizes = (over: Record<string, Size> = {}) =>
  new Map<string, Size>(
    ['a', 'b', 's'].map((id) => [id, over[id] ?? { width: 100, height: 50 }] as [string, Size]),
  );
const calls = () => vi.mocked(resolvePushes).mock.calls.length;

describe('layoutFrames cache', () => {
  beforeEach(() => {
    // A different canvas, so the previous test's entry can't match.
    layoutFrames(model(['x']), [node('zone', 0, 0), node('x', 9000, 9000)], sizes({ x: { width: 1, height: 1 } }));
    vi.mocked(resolvePushes).mockClear();
  });

  it('equal content returns the cached layout without resolving again', () => {
    const first = layoutFrames(model(), nodes(), sizes(), new Set(['a']))!;
    expect(calls()).toBe(1);
    const second = layoutFrames(model(), nodes(), sizes(), new Set(['a']))!;
    expect(calls()).toBe(1);
    expect(second).toBe(first);
  });

  it('recomputes when a node moves', () => {
    layoutFrames(model(), nodes(), sizes());
    layoutFrames(model(), nodes({ s: [151, 120] }), sizes());
    expect(calls()).toBe(2);
  });

  it('recomputes when a node is resized', () => {
    layoutFrames(model(), nodes(), sizes());
    layoutFrames(model(), nodes(), sizes({ s: { width: 101, height: 50 } }));
    expect(calls()).toBe(2);
  });

  it('recomputes when membership changes', () => {
    layoutFrames(model(), nodes(), sizes());
    layoutFrames(model(['a', 'b', 's']), nodes(), sizes());
    expect(calls()).toBe(2);
  });

  it('recomputes for a different canvas', () => {
    layoutFrames(model(), nodes(), sizes());
    layoutFrames(model(['x']), [node('zone', 0, 0), node('x', 5, 5)], sizes({ x: { width: 10, height: 10 } }));
    expect(calls()).toBe(2);
  });

  it('recomputes when the fixed set changes', () => {
    layoutFrames(model(), nodes(), sizes(), new Set(['s']));
    layoutFrames(model(), nodes(), sizes(), new Set());
    expect(calls()).toBe(2);
  });

  it('a fixed node stays put and a free one is pushed, from the cache too', () => {
    const fresh = layoutFrames(model(), nodes(), sizes(), new Set(['s']))!;
    expect(fresh.pushed.has('s')).toBe(false);
    const free = layoutFrames(model(), nodes(), sizes())!;
    expect(free.pushed.has('s')).toBe(true);
  });
});
