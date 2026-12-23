import { useStore, type StoreApi } from 'zustand';
import { createSession, type Session, type SessionStores } from './session';
import { useSession } from './context';

// Lets code that predates sessions keep calling `useXStore.getState()`: each store hook also
// carries zustand's static API, aimed at one default session. Temporary, until every call site
// reaches its session directly.

/** The state a session store holds. */
export type StoreState<S> = S extends StoreApi<infer T> ? T : never;

/** A store hook, `useX()` or `useX(selector)`, with the store's API attached as statics. */
export type BoundStore<T> = {
  (): T;
  <U>(selector: (state: T) => U): U;
} & StoreApi<T>;

let fallback: Session | undefined;

/**
 * The session the statics reach, and the one a hook reads outside any provider. Built on first
 * use, once per module graph: the website renders it in its provider; a test file gets a fresh one.
 */
export function defaultSession(): Session {
  return (fallback ??= createSession());
}

/** The hook for one session store: it reads the provider's session, the statics the default's. */
export function sessionStore<K extends keyof SessionStores>(key: K): BoundStore<StoreState<SessionStores[K]>> {
  type T = StoreState<SessionStores[K]>;
  const fromDefault = () => defaultSession()[key] as StoreApi<T>;

  function useBoundStore(selector?: (state: T) => unknown) {
    return useStore(useSession()[key] as StoreApi<T>, selector ?? identity);
  }

  const statics: StoreApi<T> = {
    getState: () => fromDefault().getState(),
    getInitialState: () => fromDefault().getInitialState(),
    setState: ((...args: Parameters<StoreApi<T>['setState']>) =>
      fromDefault().setState(...args)) as StoreApi<T>['setState'],
    subscribe: (listener) => fromDefault().subscribe(listener),
  };
  return Object.assign(useBoundStore, statics) as BoundStore<T>;
}

function identity<T>(value: T): T {
  return value;
}
