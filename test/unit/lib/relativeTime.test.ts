import { describe, it, expect } from 'vitest';
import { relativeTime } from '@/lib/relativeTime';

describe('relativeTime', () => {
  const NOW = Date.parse('2026-12-20T10:00:00Z');
  const ago = (ms: number) => relativeTime(NOW - ms, NOW);

  it('says how long ago, briefly, as Recent shows it ("copied 2 h ago")', () => {
    expect(ago(0)).toBe('just now');
    expect(ago(59_999)).toBe('just now');
    expect(ago(60_000)).toBe('1 min ago');
    expect(ago(59 * 60_000)).toBe('59 min ago');
    expect(ago(2 * 3_600_000)).toBe('2 h ago');
    expect(ago(23 * 3_600_000 + 59 * 60_000)).toBe('23 h ago');
    expect(ago(3 * 86_400_000)).toBe('3 d ago');
    expect(ago(6 * 86_400_000)).toBe('6 d ago');
  });

  it('gives the date from a week on', () => {
    const then = NOW - 7 * 86_400_000;
    expect(relativeTime(then, NOW)).toBe(`on ${new Date(then).toLocaleDateString()}`);
  });

  it('a time ahead of the clock (another device set it) is just now', () => {
    expect(relativeTime(NOW + 5_000, NOW)).toBe('just now');
  });
});
