import { createContext, useContext, type ReactNode } from 'react';
import type { Session } from './session';

const SessionContext = createContext<Session | null>(null);

/** Every store hook below reads this session. */
export function SessionProvider({ session, children }: { session: Session; children: ReactNode }) {
  return <SessionContext value={session}>{children}</SessionContext>;
}

/** The nearest provider's session. It throws outside any provider, and so does every session store hook. */
// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs with its provider; an edit here reloads the page
export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('No session here: render this inside a <SessionProvider>.');
  return session;
}
