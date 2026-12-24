import { createContext, useContext, type ReactNode } from 'react';
import { websiteGuest, type Guest } from './guest';

const GuestContext = createContext<Guest | null>(null);

/** Every component below behaves as a guest of `guest`. */
export function GuestProvider({ guest, children }: { guest: Guest; children: ReactNode }) {
  return <GuestContext value={guest}>{children}</GuestContext>;
}

/** The nearest provider's guest, or the website's when there is none. */
// eslint-disable-next-line react-refresh/only-export-components -- the hook belongs with its provider; an edit here reloads the page
export function useGuest(): Guest {
  return useContext(GuestContext) ?? websiteGuest();
}
