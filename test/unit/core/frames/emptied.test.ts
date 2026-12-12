import { describe, it, expect } from 'vitest';
import type { Canvas, Node } from '@/types';
import type { Point } from '@/core/frames/types';
import { atSpots, emptiedSpots, rememberFrames, type FrameMemory } from '@/core/frames/emptied';
import { box, frameModelOf } from './frameModelFixture';

const withMembers = frameModelOf({ z: { members: ['api'] } });
const emptied = frameModelOf({ z: { members: [] } });
const zone = (position?: Point): Node => ({ id: 'z', type: 'zone/vendor', contains: [], ...(position && { position }) }) as Node;
const api = { id: 'api', type: 'compute/service', position: { x: 100, y: 100 } } as Node;
const NONE = new Map<string, FrameMemory>();

/** The memory after the frame was drawn round its member at (76, 64). */
const seen = (stored?: Point) => rememberFrames(withMembers, [zone(stored), api], new Map([['z', box(76, 64, 188, 120)]]), NONE);

describe('emptiedSpots', () => {
  it('a zone never seen with members has no spot', () => {
    expect(emptiedSpots(emptied, [zone()], NONE).size).toBe(0);
    expect(emptiedSpots(emptied, [zone()], undefined).size).toBe(0);
  });

  it('a zone that has just lost its last member is drawn at its frame\'s last corner, over an old stored position', () => {
    expect(emptiedSpots(emptied, [zone()], seen())).toEqual(new Map([['z', { x: 76, y: 64 }]]));
    expect(emptiedSpots(emptied, [zone({ x: 0, y: 0 })], seen({ x: 0, y: 0 }))).toEqual(new Map([['z', { x: 76, y: 64 }]]));
  });

  it('keeps the spot while the stored position is the one it had when emptied, so an Undo of the pin keeps it', () => {
    const memory = rememberFrames(emptied, [zone()], new Map([['z', box(76, 64, 240, 140)]]), seen());
    expect(memory.get('z')).toEqual({ emptied: { at: { x: 76, y: 64 } } });
    expect(emptiedSpots(emptied, [zone()], memory).get('z')).toEqual({ x: 76, y: 64 });
    // Written there, then dragged elsewhere: the stored position wins.
    expect(emptiedSpots(emptied, [zone({ x: 76, y: 64 })], memory).size).toBe(0);
    expect(emptiedSpots(emptied, [zone({ x: 500, y: 500 })], memory).size).toBe(0);
    // Undone back to no position: the spot again.
    expect(emptiedSpots(emptied, [zone()], rememberFrames(emptied, [zone({ x: 500, y: 500 })], new Map(), memory)).get('z')).toEqual({ x: 76, y: 64 });
  });

  it('a zone with members again forgets the spot and remembers its new corner', () => {
    const memory = rememberFrames(emptied, [zone()], new Map(), seen());
    const again = rememberFrames(withMembers, [zone(), api], new Map([['z', box(300, 300, 188, 120)]]), memory);
    expect(again.get('z')).toEqual({ corner: { x: 300, y: 300 } });
    // Members not drawn yet: the old corner stays.
    expect(rememberFrames(withMembers, [zone(), api], new Map(), memory).get('z')).toEqual({ emptied: { at: { x: 76, y: 64 } } });
    expect(rememberFrames(withMembers, [zone(), api], new Map(), seen()).get('z')).toEqual({ corner: { x: 76, y: 64 } });
  });

  it('a zone that is not on the canvas keeps its memory (an Undo of its delete brings it back)', () => {
    const memory = seen();
    expect(rememberFrames(frameModelOf({}), [api], new Map(), memory).get('z')).toEqual(memory.get('z'));
  });
});

describe('atSpots', () => {
  it('the canvas with those nodes at the spots, keeping a stored size; the same object with none', () => {
    const canvas = { nodes: [{ ...zone({ x: 0, y: 0 }), position: { x: 0, y: 0, width: 300 } }, api] } as Canvas;
    expect(atSpots(canvas, new Map())).toBe(canvas);
    const moved = atSpots(canvas, new Map([['z', { x: 76, y: 64 }]]));
    expect(moved.nodes![0].position).toEqual({ x: 76, y: 64, width: 300 });
    expect(moved.nodes![1]).toBe(api);
    expect(canvas.nodes![0].position).toEqual({ x: 0, y: 0, width: 300 });
  });
});
