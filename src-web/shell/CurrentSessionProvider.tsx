import { useSyncExternalStore, type ReactNode } from 'react';
import { SessionProvider } from '@/session';
import { currentSession, subscribeCurrentSession } from './currentSession';

/**
 * Puts the website's current session in context, and re-renders with the new one each time an open replaces
 * it. Sessions are made at start-up and in the open actions, never while rendering.
 */
export function CurrentSessionProvider({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(subscribeCurrentSession, currentSession, currentSession);
  return <SessionProvider session={session}>{children}</SessionProvider>;
}
