import type { StoreApi } from 'zustand';
import type { ReactFlowInstance } from '@xyflow/react';
import { createToolStore, type ToolState } from '@/store/toolStore';
import { createClipboardStore, type ClipboardStoreState } from '@/store/clipboardStore';
import { createPinActionStore, type PinActionState } from '@/store/pinActionStore';
import { createNodeSizeStore, type NodeSizeStoreState } from '@/store/nodeSizeStore';
import { createPlacementStore, type PlacementStoreState } from '@/store/placementStore';
import { createValidationStore, type ValidationStoreState } from '@/store/validationStore';
import { createZoneDialogStore, type ZoneDialogState } from '@/store/zoneDialogStore';
import { createJobDialogStore, type JobDialogState } from '@/store/jobDialogStore';
import { createDiffStore, type DiffStoreState } from '@/store/diffStore';
import { createHistoryStore, type HistoryStoreState } from '@/store/historyStore';
import { createNavigationStore, type NavigationStoreState } from '@/store/navigationStore';
import { createCanvasStore, type CanvasStoreState } from '@/store/canvasStore';
import { createGraphStore, type GraphStoreState } from '@/store/graphStore';
import { createBaseStore, type BaseStoreState } from '@/store/baseStore';
import { createFileStore, type FileStoreState } from '@/store/fileStore';
import { createTypesStore, type RegistryStoreState } from '@/store/registryStore';
import { createDiskSyncStore, type DiskSyncState } from '@/store/diskSyncStore';
import type { ProjectSource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import type { CanvasCommand } from './canvasCommands';
import { createSessionFiles, type SessionFileNames } from '@/storage/sessionFiles';

/** One zustand store per key, each holding one open project's state. */
export interface SessionStores {
  tool: StoreApi<ToolState>;
  clipboard: StoreApi<ClipboardStoreState>;
  pinAction: StoreApi<PinActionState>;
  nodeSize: StoreApi<NodeSizeStoreState>;
  placement: StoreApi<PlacementStoreState>;
  validation: StoreApi<ValidationStoreState>;
  zoneDialog: StoreApi<ZoneDialogState>;
  jobDialog: StoreApi<JobDialogState>;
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
  jobDialog: (s) => createJobDialogStore(s),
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

/** Why an edit is refused. */
export type EditRefusal = 'project-view-only' | 'canvas-unreadable';

/** Whether an edit may go ahead, and if not, why. */
export type EditGate = { ok: true } | { ok: false; reason: EditRefusal };

/** The project half of `Session.canEdit`: no project, or a source that can be written. */
export function sourceWritable(source: ProjectSource | null): boolean {
  return !source || source.capabilities.write;
}

/** What the canvas is to centre, on the canvas `canvasId`: `fit` frames it on the canvas shown. */
export interface ViewFocus {
  canvasId: string;
  fit: () => void;
  /** Left by a walk step: the walk starting over or ending drops it, as it drops the step's mark. */
  walk?: boolean;
}

/**
 * The canvas on screen for a session: registered by the Canvas while it is mounted. A plain object,
 * not a store: nothing renders from it, and readers read it at the moment they act.
 */
export interface SessionView {
  reactFlow: ReactFlowInstance | null;
  canvasElement: HTMLElement | null;
  /** Where the Canvas takes commands (fit view, auto layout, open the palette). Null while no canvas is mounted. */
  command: ((command: CanvasCommand) => void) | null;
  /**
   * The latest target a walk step or a reveal has asked the canvas to centre (revealStep, revealNode, revealCanvas).
   * An arrival fit of its canvas, which waits for that canvas to be measured, frames it instead of the whole canvas
   * or its saved view and takes it; an arrival on any other canvas drops it.
   */
  focus: ViewFocus | null;
  /**
   * The canvas the view is framed for: the canvas React Flow shows, once its arrival fit has run or has found
   * nothing to frame, or while that fit waits only for an extending project's base (`awaitingBase`). Null while no
   * canvas is mounted, and from the commit that shows another canvas, or the moment its fit is re-armed, until that
   * fit has run. Until that commit it still names the canvas left: the navigation store can name another canvas
   * before React has drawn it, so this, not the store, says what the view on screen is of. A target for any canvas
   * but this one is left in `focus` for that canvas's arrival fit, and only this canvas's view is saved as a
   * navigation leaves it.
   */
  framedCanvasId: string | null;
  /**
   * The canvas framed waits for an extending project's base, which may never come: it counts as framed as the view
   * stands, and its own fit follows the base. A target framed there is also kept in `focus`, so that fit frames it
   * again on the combined canvas.
   */
  awaitingBase: boolean;
  /**
   * The selection the latest walk step made, as its selectionKeyOf key, recorded before the step selects it. The
   * details panel over the canvas (RightPanelOverlay) does not open for it, as the change list already shows the step.
   * It holds while that is the selection: the canvas store drops it at any other.
   */
  walkSelection: string | null;
}

/** Everything one open project holds: its stores, and the cleanups for what it started. */
export interface Session extends SessionStores {
  readonly id: string;
  readonly view: SessionView;
  /** The file names this project has noted, so a new file never reuses one. A plain object, not a store. */
  readonly files: SessionFileNames;
  /**
   * The one answer to "can this be edited?", read at the moment of asking, never cached. No project means editable.
   * A disposed session refuses every scope.
   * - no scope: the session's current source;
   * - a canvas id: that too, and the disk sync may hold the canvas unreadable. The project reason comes first:
   *   an unreadable canvas is moot in a view-only project;
   * - a file system: an open still in progress answers with the source it started with, while the session
   *   still shows the last one (the gate exists before `source` is stored); a file system this session
   *   opened that isn't the open project's answers with the source it was last opened with; any other
   *   answers as the open project does.
   */
  canEdit(scope?: string | FileSystem): EditGate;
  /**
   * Registers cleanup; dispose() runs each once, newest first. Returns a release that drops this
   * entry, for a cleanup that has already run some other way (idempotent; a no-op after dispose).
   */
  own(stop: () => void): () => void;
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
  const stops: Array<{ stop: () => void }> = [];
  let disposed = false;
  const view: SessionView = {
    reactFlow: null,
    canvasElement: null,
    command: null,
    focus: null,
    framedCanvasId: null,
    awaitingBase: false,
    walkSelection: null,
  };

  const session = {
    id: `session-${++lastId}`,
    view,
    files: createSessionFiles(),
    get disposed() {
      return disposed;
    },
    canEdit(scope?: string | FileSystem): EditGate {
      if (disposed) return { ok: false, reason: 'project-view-only' };
      const opening = typeof scope === 'object' ? session.file.getState().openingSource(scope) : undefined;
      if (!sourceWritable(opening ?? session.file.getState().source)) return { ok: false, reason: 'project-view-only' };
      if (typeof scope === 'string' && session.diskSync.getState().readOnly.has(scope)) {
        return { ok: false, reason: 'canvas-unreadable' };
      }
      return { ok: true };
    },
    own(stop: () => void) {
      if (disposed) {
        stop();
        return () => {};
      }
      const entry = { stop };
      stops.push(entry);
      return () => {
        const at = stops.indexOf(entry);
        if (at >= 0) stops.splice(at, 1);
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const errors: unknown[] = [];
      while (stops.length > 0) {
        try {
          stops.pop()!.stop();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length > 0) throw errors[0];
    },
  } as Session;

  session.own(() => {
    view.reactFlow = null;
    view.canvasElement = null;
    view.command = null;
    view.focus = null;
    view.framedCanvasId = null;
    view.awaitingBase = false;
    view.walkSelection = null;
  });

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
