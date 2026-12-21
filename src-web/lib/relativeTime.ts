const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `then` was, briefly: "just now", "5 min ago", "2 h ago", "3 d ago", then the date. */
export function relativeTime(then: number, now = Date.now()): string {
  const ago = Math.max(0, now - then);
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)} d ago`;
  return `on ${new Date(then).toLocaleDateString()}`;
}

/** The clock time of `then` to the second: "today 14:05:32", or with its date on another day ("19 Dec 14:05:32"). */
export function clockTime(then: number, now = Date.now()): string {
  const at = new Date(then);
  const today = new Date(now);
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (at.toDateString() === today.toDateString()) return `today ${time}`;
  const year = at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' as const };
  return `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...year })} ${time}`;
}

/** The names two or more copies in Recent share. */
export function sharedCopyNames(entries: readonly { name: string; kind?: string }[]): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { name, kind } of entries) {
    if (kind !== 'copy') continue;
    if (seen.has(name)) shared.add(name);
    seen.add(name);
  }
  return shared;
}

/**
 * When a copy was made, for "view only · copied {when}". A copy whose name another copy shares gets its clock
 * time: copies made back to back would otherwise all read "just now".
 */
export function copiedWhen(copiedAt: number, nameShared: boolean, now = Date.now()): string {
  return nameShared ? clockTime(copiedAt, now) : relativeTime(copiedAt, now);
}
