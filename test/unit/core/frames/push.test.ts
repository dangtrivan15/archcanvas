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
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const pad = (k: number) => String(k).padStart(2, '0');

/**
 * A tower of `n + 1` nested frames, each blocked by the fixed node `f` innermost. Inside each `p`, to
 * the right of the next `p` down, sits a movable frame `s` round one node `t`. The deepest `s` starts
 * 10px over its neighbour: pushed right 26px, it grows its parent over the next `s` up (16px away),
 * which is pushed 26px in turn, and so on to the top. Only rectangles recomputed after a move see it.
 * The `s` ids sort top-down, so each round climbs one level; with `deepFirst`, bottom-up, so one round
 * climbs them all.
 */
function tower(n: number, deepFirst = false) {
  const spec: Record<string, { members: string[]; parent?: string }> = {};
  const boxes = new Map<string, Box>([['f', box(0, 0)]]);
  const t: string[] = [];
  const xs: number[] = [];
  spec[`p${pad(n)}`] = { members: ['f'], parent: n > 0 ? `p${pad(n - 1)}` : undefined };
  let right = 144; // p{n}'s rectangle round f
  for (let j = n - 1; j >= 0; j--) {
    const id = pad(deepFirst ? n - 1 - j : j);
    const left = j === n - 1 ? right - 10 : right + 16;
    t[j] = `t${id}`;
    xs[j] = left + 24;
    boxes.set(t[j], box(xs[j], 0));
    spec[`s${id}`] = { members: [t[j]], parent: `p${pad(j)}` };
    spec[`p${pad(j)}`] = { members: [`p${pad(j + 1)}`, `s${id}`], parent: j > 0 ? `p${pad(j - 1)}` : undefined };
    right = left + 168 + 24;
  }
  return { model: frameModelOf(spec), boxes, fixed: new Set(['f']), t, xs };
}

/** Two frames of two nodes each; the second is the first moved by (30, 30), so their rectangles overlap. */
function twins() {
  const model = shorthand({ za: ['a1', 'a2'], zb: ['b1', 'b2'] });
  const boxes = new Map([
    ['a1', box(0, 0)], ['a2', box(300, 0)],
    ['b1', box(30, 30)], ['b2', box(330, 30)],
  ]);
  return { model, boxes };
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
    const { model, boxes, fixed, t, xs } = tower(3);
    expect(plain(resolvePushes(model, boxes, none, fixed))).toEqual(
      Object.fromEntries(t.map((id, j) => [id, { x: xs[j] + 26, y: 0 }])),
    );
  });

  it('recomputes rectangles after every move, not once a round', () => {
    const { model, boxes, fixed, t } = tower(10, true);
    expect(resolvePushes(model, boxes, none, fixed).size).toBe(t.length);
  });

  it('stops after PUSH_MAX_ROUNDS and leaves the rest', () => {
    const { model, boxes, fixed, t, xs } = tower(10);
    const result = resolvePushes(model, boxes, none, fixed);
    expect(result.size).toBe(PUSH_MAX_ROUNDS);
    for (let j = 2; j < 10; j++) expect(result.get(t[j])).toEqual({ x: xs[j] + 26, y: 0 });
    expect(result.has(t[0])).toBe(false);
    expect(result.has(t[1])).toBe(false);
  });

  it('is deterministic under reordered input', () => {
    const { model, boxes, fixed } = tower(3);
    const reversed: FrameModel = { ...model, frames: new Map([...model.frames].reverse()) };
    const a = resolvePushes(model, boxes, none, fixed);
    const b = resolvePushes(reversed, new Map([...boxes].reverse()), none, new Set([...fixed].reverse()));
    expect(Object.fromEntries(b)).toEqual(Object.fromEntries(a));
  });

  describe('pushes are hierarchical', () => {
    it('of two overlapping frames, the one holding a first-mover moves whole; the other and its members stay', () => {
      const { model, boxes } = twins();
      // zb's rectangle (6,-6) 468 × 112 leaves za's (-24,-36) 468 × 112 fastest downwards: 98px.
      expect(plain(resolvePushes(model, boxes, none, undefined, new Set(['b2'])))).toEqual({
        b1: { x: 30, y: 128 },
        b2: { x: 330, y: 128 },
      });
    });

    it('without first-movers, overlapping frames resolve by id: the first frame moves whole', () => {
      // zb's rectangle (76,64) 168 × 112 sits on za's (-24,-36) 168 × 312; za leaves it fastest leftwards.
      const model = shorthand({ za: ['a1', 'a2'], zb: ['b1'] });
      const boxes = new Map([['a1', box(0, 0)], ['a2', box(0, 200)], ['b1', box(100, 100)]]);
      const expected = { a1: { x: -84, y: 0 }, a2: { x: -84, y: 200 } };
      expect(plain(resolvePushes(model, boxes, none))).toEqual(expected);
      const reversed: FrameModel = { ...model, frames: new Map([...model.frames].reverse()) };
      expect(plain(resolvePushes(reversed, new Map([...boxes].reverse()), none))).toEqual(expected);
    });

    it('a member never leaves its own frame to escape one outside it: its frame moves instead', () => {
      // `outer` can't move (it holds a fixed node). Only `m` overlaps it, but `zone` leaves as a whole.
      const model = shorthand({ outer: ['pin'], zone: ['k', 'm'] });
      const boxes = new Map([['pin', box(0, 0)], ['k', box(400, 0)], ['m', box(130, 0)]]);
      expect(plain(resolvePushes(model, boxes, none, new Set(['pin'])))).toEqual({
        k: { x: 454, y: 0 },
        m: { x: 184, y: 0 },
      });
    });

    it('a member is still pushed out of a frame nested beside it in its own frame', () => {
      const model = frameModelOf({ outer: { members: ['inner', 'n'] }, inner: { members: ['pin'], parent: 'outer' } });
      const boxes = new Map([['pin', box(0, 0)], ['n', box(130, 0)]]);
      expect(plain(resolvePushes(model, boxes, none, new Set(['pin'])))).toEqual({ n: { x: 160, y: 0 } });
    });

    it('a member leaves only frames beside it, but never lands in any frame it is not part of', () => {
      // n must leave `inner`. Its shortest exit (60px right) lands over `beside`, outside n's own frame:
      // `outer` would grow over `beside`, and neither can move. Down (92px) lands in no frame.
      const model = frameModelOf({
        outer: { members: ['inner', 'n'] },
        inner: { members: ['pin'], parent: 'outer' },
        beside: { members: ['b'] },
      });
      const boxes = new Map([['pin', box(0, 0)], ['n', box(100, 0)], ['b', box(284, 0)]]);
      const pushed = resolvePushes(model, boxes, none, new Set(['pin', 'b']));
      expect(plain(pushed)).toEqual({ n: { x: 100, y: 92 } });

      const after = new Map([...boxes].map(([id, b]) => [id, { ...b, ...pushed.get(id) }]));
      const rects = frameRects(model, after, none);
      expect(overlaps(rects.get('outer')!, rects.get('beside')!)).toBe(false);
    });

    it('a node the first-movers now cover is still pushed out', () => {
      // z grew over n because api moved: z goes first, and n still leaves it.
      const boxes = new Map([['api', api], ['n', box(130, 10)]]);
      expect(plain(resolvePushes(anchored, boxes, none, undefined, new Set(['api'])))).toEqual({ n: { x: 160, y: 10 } });
    });
  });
});
