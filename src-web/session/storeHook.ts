import { useStore, type StoreApi } from 'zustand';
import type { SessionStores } from './session';
import { useSession } from './context';

// A session store's hook reads that store on the session in context.

/** The state a session store holds. */
export type StoreState<S> = S extends StoreApi<infer T> ? T : never;

/** A session store's hook: `useX()` for its whole state, or `useX(selector)` for a part of it. */
export type SessionStoreHook<T> = {
  (): T;
  <U>(selector: (state: T) => U): U;
};

/** The hook for the session store under `key`: it finds the session with `useSession()`. */
export function sessionStore<K extends keyof SessionStores>(key: K): SessionStoreHook<StoreState<SessionStores[K]>> {
  type T = StoreState<SessionStores[K]>;
  function useSessionStore(selector?: (state: T) => unknown) {
    return useStore(useSession()[key] as StoreApi<T>, selector ?? identity);
  }
  return useSessionStore as SessionStoreHook<T>;
}

function identity<T>(value: T): T {
  return value;
}
