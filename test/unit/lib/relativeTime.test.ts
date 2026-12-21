import { describe, it, expect } from 'vitest';
import { clockTime, copiedWhen, relativeTime, sharedCopyNames } from '@/lib/relativeTime';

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

describe('clockTime', () => {
  // Local times, so the day boundary is the viewer's.
  const NOW = new Date(2026, 11, 20, 14, 5, 50).getTime();
  const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  it('is "today" and the time to the second, so copies a few seconds apart differ', () => {
    const a = new Date(2026, 11, 20, 14, 5, 20).getTime();
    const b = new Date(2026, 11, 20, 14, 5, 45).getTime();
    expect(clockTime(a, NOW)).toBe(`today ${time(a)}`);
    expect(clockTime(b, NOW)).toBe(`today ${time(b)}`);
    expect(clockTime(a, NOW)).not.toBe(clockTime(b, NOW));
  });

  it('names the day on another day, and the year in another year', () => {
    const yesterday = new Date(2026, 11, 19, 9, 0, 1).getTime();
    expect(clockTime(yesterday, NOW)).toBe(
      `${new Date(yesterday).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time(yesterday)}`,
    );
    const lastYear = new Date(2025, 11, 20, 9, 0, 1).getTime();
    expect(clockTime(lastYear, NOW)).toBe(
      `${new Date(lastYear).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} ${time(lastYear)}`,
    );
  });
});

describe('copiedWhen and sharedCopyNames', () => {
  const NOW = new Date(2026, 11, 20, 14, 5, 50).getTime();

  it('a copy with its own name says how long ago; one whose name is shared gives its clock time', () => {
    const at = NOW - 30_000;
    expect(copiedWhen(at, false, NOW)).toBe('just now');
    expect(copiedWhen(at, true, NOW)).toBe(clockTime(at, NOW));
  });

  it('finds the names two or more copies share, never counting folders', () => {
    const shared = sharedCopyNames([
      { name: 'Shop', kind: 'copy' },
      { name: 'Shop', kind: 'copy' },
      { name: 'Docs', kind: 'copy' },
      { name: 'Docs' },
      { name: 'Site', kind: 'folder' },
      { name: 'Site', kind: 'folder' },
    ]);
    expect([...shared]).toEqual(['Shop']);
  });
});
