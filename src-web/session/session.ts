import type { StoreApi } from 'zustand';
import { createToolStore, type ToolState } from '@/store/toolStore';
import { createClipboardStore, type ClipboardStoreState } from '@/store/clipboardStore';
import { createPinActionStore, type PinActionState } from '@/store/pinActionStore';
import { createNodeSizeStore, type NodeSizeStoreState } from '@/store/nodeSizeStore';

/** One zustand store per key, each holding one open project's state. */
export interface SessionStores {
  tool: StoreApi<ToolState>;
  clipboard: StoreApi<ClipboardStoreState>;
  pinAction: StoreApi<PinActionState>;
  nodeSize: StoreApi<NodeSizeStoreState>;
}

/** Everything one open project holds: its stores, and the cleanups for what it started. */
export interface Session extends SessionStores {
  readonly id: string;
  /** Registers cleanup; dispose() runs each once, newest first. */
  own(stop: () => void): void;
  /** Idempotent. Stores keep their last state; nothing the session started keeps running. */
  dispose(): void;
  readonly disposed: boolean;
}

let lastId = 0;

/**
 * A new session. Each store is built the first time its key is read, so building a session
 * starts nothing, and a store module a test has mocked is only reached when code uses it.
 */
export function createSession(): Session {
  const stops: Array<() => void> = [];
  let disposed = false;

  const session = {
    id: `session-${++lastId}`,
    get disposed() {
      return disposed;
    },
    own(stop: () => void) {
      if (disposed) stop();
      else stops.push(stop);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const errors: unknown[] = [];
      while (stops.length > 0) {
        try {
          stops.pop()!();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length > 0) throw errors[0];
    },
  } as Session;

  // The arrows read each factory only when the store is first built.
  lazy(session, 'tool', () => createToolStore(session));
  lazy(session, 'clipboard', () => createClipboardStore(session));
  lazy(session, 'pinAction', () => createPinActionStore(session));
  lazy(session, 'nodeSize', () => createNodeSizeStore(session));

  return session;
}

function lazy<K extends keyof SessionStores>(
  session: Session,
  key: K,
  build: () => SessionStores[K],
): void {
  let store: SessionStores[K] | undefined;
  Object.defineProperty(session, key, {
    enumerable: true,
    get: () => (store ??= build()),
  });
}
