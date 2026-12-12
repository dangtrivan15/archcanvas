import { describe, it, expect } from 'vitest';
import { frameAt, membershipAfterDrop } from '@/core/frames/drop';
import type { Box } from '@/core/frames/types';
import { box, frameModelOf } from './frameModelFixture';

const model = frameModelOf(
  {
    I: { members: ['b'], parent: 'O' },
    O: { members: ['I', 'a', 'c'] },
    S: { members: ['s', 'c'] },
  },
  ['c'],
);
const rectsBefore = new Map<string, Box>([
  ['O', box(0, 0, 600, 400)],
  ['I', box(50, 60, 250, 200)],
  ['S', box(800, 0, 300, 200)],
]);
const drop = (...entries: [string, Box][]) => membershipAfterDrop(model, rectsBefore, new Map(entries));

describe('membershipAfterDrop', () => {
  it('a box still overlapping its frame stays a member (nudge outward)', () => {
    expect(drop(['a', box(550, 100)])).toEqual({ changes: [], refused: false });
  });

  it('leaving needs the whole box outside, measured on the frames before the drag', () => {
    expect(drop(['a', box(650, 100)]).changes).toEqual([{ nodeId: 'a', from: 'O' }]);
  });

  it('leaving into another frame', () => {
    expect(drop(['a', box(900, 50)]).changes).toEqual([{ nodeId: 'a', from: 'O', to: 'S' }]);
  });

  it('entering needs the centre inside; the innermost wins', () => {
    expect(drop(['x', box(100, 100)]).changes).toEqual([{ nodeId: 'x', to: 'I' }]);
    expect(drop(['x', box(700, 10)]).changes).toEqual([]);
  });

  it('a member moves deeper into a nested frame', () => {
    expect(drop(['a', box(100, 100)]).changes).toEqual([{ nodeId: 'a', from: 'O', to: 'I' }]);
  });

  it('leaving an inner frame needs the whole box outside it', () => {
    expect(drop(['b', box(280, 100)]).changes).toEqual([]);
    expect(drop(['b', box(350, 100)]).changes).toEqual([{ nodeId: 'b', from: 'I', to: 'O' }]);
  });

  it('nodes dragged with their own zone keep their membership', () => {
    expect(drop(['I', box(820, 10, 250, 200)], ['b', box(870, 70)]).changes).toEqual([
      { nodeId: 'I', from: 'O', to: 'S' },
    ]);
  });

  it('a zone dropped into its own descendant is refused', () => {
    expect(drop(['O', box(-120, -40, 600, 400)], ['x', box(100, 100)])).toEqual({
      changes: [],
      refused: true,
    });
  });

  it('a conflict node never changes membership', () => {
    expect(drop(['c', box(2000, 2000)]).changes).toEqual([]);
  });

  it('changes are sorted by node id', () => {
    const { changes } = drop(['x', box(100, 100)], ['a', box(900, 50)]);
    expect(changes.map((c) => c.nodeId)).toEqual(['a', 'x']);
  });
});

describe('frameAt', () => {
  it('gives the innermost frame holding the centre', () => {
    expect(frameAt(model, rectsBefore, box(100, 100))).toBe('I');
    expect(frameAt(model, rectsBefore, box(400, 300))).toBe('O');
    expect(frameAt(model, rectsBefore, box(650, 100))).toBeUndefined();
  });
});
