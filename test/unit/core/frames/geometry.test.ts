import { describe, it, expect } from 'vitest';
import {
  FRAME_PADDING,
  FRAME_LABEL_BAND,
  FRAME_RADIUS,
  EMPTY_FRAME,
  UNMEASURED_NODE,
  frameRects,
} from '@/core/frames/geometry';
import type { Point } from '@/core/frames/types';
import { box, frameModelOf } from './frameModelFixture';

const boxes = new Map([
  ['api', box(100, 100)],
  ['db', box(300, 200, 160, 60)],
]);
const none = new Map<string, Point>();

describe('frameRects', () => {
  it('constants', () => {
    expect([FRAME_PADDING, FRAME_LABEL_BAND, FRAME_RADIUS]).toEqual([24, 36, 12]);
    expect(EMPTY_FRAME).toEqual({ width: 240, height: 140 });
    expect(UNMEASURED_NODE).toEqual({ width: 120, height: 52 });
  });

  it("a frame is its members' union plus padding and label band; its own origin is ignored", () => {
    const model = frameModelOf({ z: { members: ['api', 'db'] } });
    const rects = frameRects(model, boxes, new Map([['z', { x: 900, y: 900 }]]));
    expect(rects.get('z')).toEqual({ x: 76, y: 64, width: 408, height: 220 });
  });

  it('a nested frame counts as its rectangle', () => {
    const model = frameModelOf({
      inner: { members: ['db'], parent: 'outer' },
      outer: { members: ['inner', 'api'] },
    });
    const rects = frameRects(model, boxes, none);
    expect(rects.get('inner')).toEqual({ x: 276, y: 164, width: 208, height: 120 });
    expect(rects.get('outer')).toEqual({ x: 76, y: 64, width: 432, height: 244 });
  });

  it('an empty frame sits at its origin at EMPTY_FRAME; with no origin it has none', () => {
    const model = frameModelOf({ e: { members: [] }, lost: { members: [] } });
    const rects = frameRects(model, boxes, new Map([['e', { x: 10, y: 20 }]]));
    expect(rects.get('e')).toEqual({ x: 10, y: 20, width: 240, height: 140 });
    expect(rects.has('lost')).toBe(false);
  });

  it('a member with no box is skipped; with none, the empty rule', () => {
    const model = frameModelOf({ z: { members: ['api', 'ghost'] }, y: { members: ['ghost'] } });
    const rects = frameRects(model, boxes, new Map([['y', { x: 0, y: 0 }]]));
    expect(rects.get('z')).toEqual({ x: 76, y: 64, width: 168, height: 112 });
    expect(rects.get('y')).toEqual({ x: 0, y: 0, width: 240, height: 140 });
  });

  it('a frame with members but no member box and no origin has no rectangle and adds nothing to its parent', () => {
    const model = frameModelOf({
      w: { members: ['ghost'], parent: 'o' },
      o: { members: ['w', 'api'] },
    });
    const rects = frameRects(model, boxes, none);
    expect(rects.has('w')).toBe(false);
    expect(rects.get('o')).toEqual({ x: 76, y: 64, width: 168, height: 112 });
  });

  it('a conflict node is inside both frames', () => {
    const model = frameModelOf({ a: { members: ['api', 'db'] }, b: { members: ['db'] } }, ['db']);
    const rects = frameRects(model, boxes, none);
    expect(rects.get('a')).toEqual({ x: 76, y: 64, width: 408, height: 220 });
    expect(rects.get('b')).toEqual({ x: 276, y: 164, width: 208, height: 120 });
  });
});
