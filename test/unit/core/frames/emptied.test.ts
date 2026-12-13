import { describe, it, expect } from 'vitest';
import type { Canvas, Node } from '@/types';
import type { Box, FrameModel, Point } from '@/core/frames/types';
import { atSpots, emptiedSpots, rememberFrames, type FrameMemory } from '@/core/frames/emptied';
import { box, frameModelOf } from './frameModelFixture';

const filled = frameModelOf({ z: { members: ['api'] } });
const empty = frameModelOf({ z: { members: [] } });
const zone = (position?: Point): Node => ({ id: 'z', type: 'zone/vendor', contains: [], ...(position && { position }) }) as Node;
const api = { id: 'api', type: 'compute/service', position: { x: 100, y: 100 } } as Node;
const NONE = new Map<string, FrameMemory>();
const C = { x: 76, y: 64 };
const P = { x: 500, y: 100 };

/** The memory after one render per step: the zone's model, its stored position, and its frame's rectangle. */
const run = (steps: [FrameModel, Point | undefined, Box | undefined][], memory: ReadonlyMap<string, FrameMemory> = NONE) =>
  steps.reduce(
    (mem, [model, stored, rect]) => rememberFrames(model, [zone(stored), api], rect ? new Map([['z', rect]]) : new Map(), mem),
    memory,
  );
/** Drawn round its member, with its frame at C. */
const framedAtC = (stored?: Point): [FrameModel, Point | undefined, Box] => [filled, stored, box(C.x, C.y, 188, 120)];
const spotOf = (memory: ReadonlyMap<string, FrameMemory> | undefined, stored?: Point) =>
  emptiedSpots(empty, [zone(stored)], memory).get('z');

describe('emptiedSpots', () => {
  it('a zone never seen with members has no spot', () => {
    expect(spotOf(NONE)).toBeUndefined();
    expect(spotOf(undefined)).toBeUndefined();
    expect(spotOf(run([[empty, P, box(P.x, P.y, 240, 140)]]), P)).toBeUndefined();
  });

  it("a zone that loses its last member keeps its frame's corner over a stale or missing stored position", () => {
    expect(spotOf(run([framedAtC()]))).toEqual(C);
    // Stored before zones were frames, and never drawn there since.
    expect(spotOf(run([framedAtC({ x: 0, y: 0 })]), { x: 0, y: 0 })).toEqual(C);
  });

  it('keeps the spot while the stored position is the one it had when emptied, so an Undo of the pin keeps it', () => {
    const memory = run([framedAtC(), [empty, undefined, box(C.x, C.y, 240, 140)]]);
    expect(spotOf(memory)).toEqual(C);
    // Written there, then dragged elsewhere: the stored position wins.
    expect(spotOf(memory, C)).toBeUndefined();
    expect(spotOf(memory, { x: 900, y: 900 })).toBeUndefined();
    // Undone back to no position: the spot again.
    expect(spotOf(run([[empty, { x: 900, y: 900 }, undefined]], memory))).toEqual(C);
  });

  it('a stored position the session saw it drawn at wins: an empty zone filled, then emptied again, goes back', () => {
    const memory = run([[empty, P, box(P.x, P.y, 240, 140)], framedAtC(P)]);
    expect(spotOf(memory, P)).toBeUndefined();
    // Settled: once drawn back at P, a later stray position change and its Undo never bring the corner back.
    const settled = run([[empty, P, box(P.x, P.y, 240, 140)], [empty, { x: 900, y: 0 }, undefined]], memory);
    expect(spotOf(settled, P)).toBeUndefined();
  });

  it('a frame moved since it was filled (frame drag, Auto Layout): the zone stays at the last corner, not its seen position', () => {
    const C2 = { x: 300, y: 220 };
    const moved = run([[empty, P, box(P.x, P.y, 240, 140)], framedAtC(P), [filled, P, box(C2.x, C2.y, 188, 120)]]);
    expect(spotOf(moved, P)).toEqual(C2);
    // Two members, one deleted (the frame shrinks to a new corner), then the other: the last corner.
    const shrunk = run([[empty, P, box(P.x, P.y, 240, 140)], framedAtC(P), [filled, P, box(C.x + 40, C.y + 30, 100, 80)]]);
    expect(spotOf(shrunk, P)).toEqual({ x: C.x + 40, y: C.y + 30 });
  });

  it('settles: once drawn at its stored position, a later stored change and its revert never bring the corner back', () => {
    const memory = run([framedAtC({ x: 0, y: 0 })]);
    expect(spotOf(memory, { x: 0, y: 0 })).toEqual(C);
    const drawnElsewhere = run([[empty, { x: 300, y: 700 }, undefined]], memory);
    expect(spotOf(drawnElsewhere, { x: 0, y: 0 })).toBeUndefined();
  });

  it('a stored position that changed as the zone emptied wins (an edit on disk that moves it, or a Move that saved its corner)', () => {
    expect(spotOf(run([framedAtC({ x: 0, y: 0 })]), { x: 300, y: 700 })).toBeUndefined();
    expect(spotOf(run([framedAtC()]), C)).toBeUndefined();
    // Stored while it had members (its auto-placed spot, saved by the first write), missing now: placement wins.
    expect(spotOf(run([framedAtC({ x: 40, y: 40 })]))).toBeUndefined();
  });

  it('members again: the corner it is drawn at then is the one it keeps when it empties', () => {
    const memory = run([framedAtC(), [empty, undefined, box(C.x, C.y, 240, 140)], [filled, undefined, box(300, 300, 188, 120)]]);
    expect(spotOf(memory)).toEqual({ x: 300, y: 300 });
    // Members not drawn yet: what it had stays.
    expect(spotOf(run([[filled, undefined, undefined]], run([framedAtC()])))).toEqual(C);
  });

  it('a zone that is not on the canvas keeps its memory (an Undo of its delete brings it back)', () => {
    const memory = rememberFrames(frameModelOf({}), [api], new Map(), run([framedAtC()]));
    expect(spotOf(memory)).toEqual(C);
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
