import { describe, it, expect } from 'vitest';
import { stackUnder } from '@/core/frames/stackDrop';
import { box } from './frameModelFixture';

describe('stackUnder', () => {
  it('returns the candidate under the box centre', () => {
    const candidates = [
      { id: 'pg', box: box(0, 0, 200, 100) },
      { id: 'redis', box: box(400, 0, 200, 100) },
    ];
    // Centre (460, 26): inside redis only, though the box's corner still overlaps nothing else.
    expect(stackUnder(box(400, 0), candidates)).toBe('redis');
    // Overlapping pg, but the centre (250, 26) is outside it.
    expect(stackUnder(box(190, 0), candidates)).toBeUndefined();
  });

  it('returns the last of overlapping candidates', () => {
    const candidates = [
      { id: 'under', box: box(0, 0, 300, 200) },
      { id: 'over', box: box(50, 50, 300, 200) },
    ];
    expect(stackUnder(box(100, 80), candidates)).toBe('over');
    expect(stackUnder(box(100, 80), [...candidates].reverse())).toBe('under');
  });

  it('returns undefined over empty canvas', () => {
    expect(stackUnder(box(0, 0), [])).toBeUndefined();
    expect(stackUnder(box(1000, 1000), [{ id: 'pg', box: box(0, 0, 200, 100) }])).toBeUndefined();
  });
});
