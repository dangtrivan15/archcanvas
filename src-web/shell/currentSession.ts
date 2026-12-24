// The one place that holds, and replaces, the website's session. Every shell module asks here for the
// session it acts on, and a shell that starts a fresh session for each open swaps it here.
import { createSession, startSessionWatchers, type Session } from '@/session';

let current: Session | undefined;
const listeners = new Set<(session: Session) => void>();

/** The website's current session. Built bare (no types load, no watchers) on its first read. */
export function currentSession(): Session {
  current ??= createSession();
  return current;
}

/**
 * Starts a fresh website session and makes it current. The caller opens into it. Nothing here awaits,
 * so the swap and the disposal of the previous session happen in one tick.
 */
export function replaceSession(): Session {
  const previous = current;
  const next = createSession();
  next.types
    .getState()
    .initialize()
    .catch((err: unknown) => console.error('[shell] Loading the built-in types failed:', err));
  // Before any 'loaded', or the watchers miss it.
  startSessionWatchers(next);
  current = next;
  for (const listener of [...listeners]) {
    try {
      listener(next);
    } catch (err) {
      console.error('[shell] A session listener failed:', err);
    }
  }
  try {
    previous?.dispose();
  } catch (err) {
    console.error('[shell] Disposing the previous session failed:', err);
  }
  return next;
}

/** `listener(next)` runs on each replace, after `next` is current and before the previous session is disposed. */
export function subscribeCurrentSession(listener: (session: Session) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
