import { createContext, useContext, type ReactNode } from 'react';
import type { Session } from './session';
import { defaultSession } from './bridge';

const SessionContext = createContext<Session | null>(null);

/** Every store hook below reads this session. */
export function SessionProvider({ session, children }: { session: Session; children: ReactNode }) {
  return <SessionContext value={session}>{children}</SessionContext>;
}

/** The nearest provider's session, or the default session outside any provider. */
// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs with its provider; an edit here reloads the page
export function useSession(): Session {
  return useContext(SessionContext) ?? defaultSession();
}
