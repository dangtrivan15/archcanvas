import type { StoreApi } from 'zustand';
import { createToolStore, type ToolState } from '@/store/toolStore';
import { createClipboardStore, type ClipboardStoreState } from '@/store/clipboardStore';
import { createPinActionStore, type PinActionState } from '@/store/pinActionStore';
import { createNodeSizeStore, type NodeSizeStoreState } from '@/store/nodeSizeStore';
import { createPlacementStore, type PlacementStoreState } from '@/store/placementStore';
import { createValidationStore, type ValidationStoreState } from '@/store/validationStore';
import { createZoneDialogStore, type ZoneDialogState } from '@/store/zoneDialogStore';
import { createDiffStore, type DiffStoreState } from '@/store/diffStore';
import { createHistoryStore, type HistoryStoreState } from '@/store/historyStore';
import { createNavigationStore, type NavigationStoreState } from '@/store/navigationStore';
import { createCanvasStore, type CanvasStoreState } from '@/store/canvasStore';
import { createGraphStore, type GraphStoreState } from '@/store/graphStore';
import { createBaseStore, type BaseStoreState } from '@/store/baseStore';
import { createFileStore, type FileStoreState } from '@/store/fileStore';
import { createTypesStore, type RegistryStoreState } from '@/store/registryStore';
import { createDiskSyncStore, type DiskSyncState } from '@/store/diskSyncStore';

/** One zustand store per key, each holding one open project's state. */
export interface SessionStores {
  tool: StoreApi<ToolState>;
  clipboard: StoreApi<ClipboardStoreState>;
  pinAction: StoreApi<PinActionState>;
  nodeSize: StoreApi<NodeSizeStoreState>;
  placement: StoreApi<PlacementStoreState>;
  validation: StoreApi<ValidationStoreState>;
  zoneDialog: StoreApi<ZoneDialogState>;
  diff: StoreApi<DiffStoreState>;
  history: StoreApi<HistoryStoreState>;
  navigation: StoreApi<NavigationStoreState>;
  canvas: StoreApi<CanvasStoreState>;
  graph: StoreApi<GraphStoreState>;
  base: StoreApi<BaseStoreState>;
  diskSync: StoreApi<DiskSyncState>;
  file: StoreApi<FileStoreState>;
  types: StoreApi<RegistryStoreState>;
}

/**
 * One builder per key: a key added to `SessionStores` without one fails typecheck. The arrows
 * read each factory only when a store is first built, so import order doesn't matter.
 */
const builders: { [K in keyof SessionStores]: (session: Session) => SessionStores[K] } = {
  tool: (s) => createToolStore(s),
  clipboard: (s) => createClipboardStore(s),
  pinAction: (s) => createPinActionStore(s),
  nodeSize: (s) => createNodeSizeStore(s),
  placement: (s) => createPlacementStore(s),
  validation: (s) => createValidationStore(s),
  zoneDialog: (s) => createZoneDialogStore(s),
  diff: (s) => createDiffStore(s),
  history: (s) => createHistoryStore(s),
  navigation: (s) => createNavigationStore(s),
  canvas: (s) => createCanvasStore(s),
  graph: (s) => createGraphStore(s),
  base: (s) => createBaseStore(s),
  diskSync: (s) => createDiskSyncStore(s),
  file: (s) => createFileStore(s),
  types: (s) => createTypesStore(s),
};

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

  for (const key of Object.keys(builders) as Array<keyof SessionStores>) {
    lazy(session, key, () => builders[key](session));
  }

  return session;
}

/** Defines a store on `session` that is built on first read. Exported for tests only. */
export function lazy<K extends keyof SessionStores>(
  session: Session,
  key: K,
  build: () => SessionStores[K],
): void {
  let store: SessionStores[K] | undefined;
  let building = false;
  Object.defineProperty(session, key, {
    enumerable: true,
    get: () => {
      if (store) return store;
      if (building) {
        throw new Error(
          `Session store "${key}" read itself while it was being built; a factory must not read another store during construction`,
        );
      }
      building = true;
      try {
        return (store = build());
      } finally {
        building = false;
      }
    },
  });
}
