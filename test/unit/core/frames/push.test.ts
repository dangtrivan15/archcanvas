import { describe, it, expect } from 'vitest';
import { PUSH_GAP, PUSH_MAX_ROUNDS, resolvePushes } from '@/core/frames/push';
import { frameRects } from '@/core/frames/geometry';
import type { Box, FrameModel, Point } from '@/core/frames/types';
import { box, frameModelOf } from './frameModelFixture';

const none = new Map<string, Point>();
const shorthand = (spec: Record<string, string[]>, conflicts: string[] = []) =>
  frameModelOf(
    Object.fromEntries(Object.entries(spec).map(([id, members]) => [id, { members }])),
    conflicts,
  );
const plain = (m: Map<string, Point>) => Object.fromEntries(m);

function chain(n: number) {
  const spec: Record<string, { members: string[] }> = {};
  const boxes = new Map<string, Box>();
  const fixed = new Set<string>();
  const xs: number[] = [];
  for (let k = 0; k < n; k++) {
    xs.push(k === 0 ? 0 : k === 1 ? 120 : xs[k - 1] + 130);
    spec[`z${k}`] = { members: [`m${n - 1 - k}`, `f${k}`] };
    boxes.set(`m${n - 1 - k}`, box(xs[k], 120 * k, 100, 52));
    boxes.set(`f${k}`, box(xs[k], 120 * k + 200, 100, 52));
    fixed.add(`f${k}`);
  }
  return { model: frameModelOf(spec), boxes, fixed, xs };
}

describe('resolvePushes', () => {
  const anchored = shorthand({ z: ['api'] });
  const api = box(0, 0);

  it('constants', () => {
    expect([PUSH_GAP, PUSH_MAX_ROUNDS]).toEqual([16, 8]);
    expect(frameRects(anchored, new Map([['api', api]]), none).get('z')).toEqual({
      x: -24, y: -36, width: 168, height: 112,
    });
  });

  it('pushes a non-member out by the shortest side, PUSH_GAP clear', () => {
    const boxes = new Map([['api', api], ['n', box(130, 10)]]);
    expect(plain(resolvePushes(anchored, boxes, none))).toEqual({ n: { x: 160, y: 10 } });
    expect(resolvePushes(anchored, boxes, none, new Set(['n'])).size).toBe(0);
  });

  it("never pushes into a frame it isn't a member of", () => {
    const model = shorthand({ z: ['api'], w: ['q'] });
    const boxes = new Map([['api', api], ['q', box(180, 0)], ['n', box(130, 10)]]);
    expect(plain(resolvePushes(model, boxes, none))).toEqual({ n: { x: 130, y: 92 } });
  });

  it('an empty frame pushes, and is pushed by its origin', () => {
    const e = shorthand({ e: [] });
    expect(
      plain(resolvePushes(e, new Map([['n', box(200, 50)]]), new Map([['e', { x: 0, y: 0 }]]))),
    ).toEqual({ n: { x: 256, y: 50 } });

    const both = shorthand({ z: ['api'], e: [] });
    expect(
      plain(
        resolvePushes(both, new Map([['api', api]]), new Map([['e', { x: 100, y: 0 }]]), new Set(['api'])),
      ),
    ).toEqual({ e: { x: 160, y: 0 } });
  });

  it('a pushed frame moves with its members as one box', () => {
    const model = shorthand({ z: ['api'], v: ['s', 't'] });
    const boxes = new Map([['api', api], ['s', box(150, 10)], ['t', box(330, 10)]]);
    expect(plain(resolvePushes(model, boxes, none, new Set(['api'])))).toEqual({
      s: { x: 184, y: 10 },
      t: { x: 364, y: 10 },
    });
  });

  it('members stay in their frames; conflict nodes and frames holding them are skipped', () => {
    const model = shorthand({ a: ['x', 'c'], b: ['c', 'y'] }, ['c']);
    const boxes = new Map([['x', box(0, 0)], ['c', box(200, 0)], ['y', box(400, 0)]]);
    expect(resolvePushes(model, boxes, none).size).toBe(0);
  });

  it('recomputes rectangles: a push that grows a frame pushes what it now covers', () => {
    const { model, boxes, fixed } = chain(3);
    expect(plain(resolvePushes(model, boxes, none, fixed))).toEqual({
      m1: { x: 140, y: 120 },
      m0: { x: 280, y: 240 },
    });
  });

  it('stops after PUSH_MAX_ROUNDS and leaves the rest', () => {
    const { model, boxes, fixed, xs } = chain(10);
    const result = resolvePushes(model, boxes, none, fixed);
    expect(result.size).toBe(8);
    for (let k = 1; k <= 8; k++) {
      expect(result.get(`m${9 - k}`)).toEqual({ x: xs[k] + 10 + 10 * k, y: 120 * k });
    }
    expect(result.has('m0')).toBe(false);
  });

  it('is deterministic under reordered input', () => {
    const { model, boxes, fixed } = chain(3);
    const reversed: FrameModel = { ...model, frames: new Map([...model.frames].reverse()) };
    const a = resolvePushes(model, boxes, none, fixed);
    const b = resolvePushes(reversed, new Map([...boxes].reverse()), none, new Set([...fixed].reverse()));
    expect(Object.fromEntries(b)).toEqual(Object.fromEntries(a));
  });
});
