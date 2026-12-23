// The session the website shell acts on. Every shell module asks here, so this is the one place
// that changes when the website starts a fresh session per open.
import { defaultSession, type Session } from '@/session';

/** The website's one session: the one its provider renders. */
export function currentSession(): Session {
  return defaultSession();
}
