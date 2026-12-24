import { createStore, type StoreApi } from 'zustand';
import type { Canvas, Node } from '@/types';
import type { Box, FrameModel, Point } from '@/core/frames/types';
import { emptiedSpots, rememberFrames, type FrameMemory } from '@/core/frames/emptied';
import {
  gridPlacement,
  placeUnpositioned,
  placementKey,
  type PlacementInput,
} from '@/core/layout/placement';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

type Positions = ReadonlyMap<string, { x: number; y: number }>;

interface PlacementEntry {
  key: string;
  positions: Positions;
}

const GHOST_PREFIX = '__ghost__';

export interface PlacementStoreState {
  /** canvasId → latest finished result */
  results: Map<string, PlacementEntry>;
  /** canvasId → auto-placed positions on screen now */
  displayed: Map<string, Positions>;
  /** canvasId → where nodes are drawn pushed out of frames they aren't members of; not written yet */
  pushed: Map<string, Positions>;

  /** Start placing a canvas unless its key is null or already stored or in flight. */
  ensure(canvasId: string, input: PlacementInput): void;
  setDisplayed(canvasId: string, positions: Positions): void;
  /** An empty map drops the canvas. */
  setPushed(canvasId: string, positions: Positions): void;
  /**
   * Forget every result, displayed and pushed position, measured size and remembered frame, and
   * orphan runs in flight (a different project opened).
   */
  reset(): void;
  /**
   * Where each zone of `canvasId` that has just lost its last member is drawn: where its frame was
   * (`emptiedSpots`). The renderer shows them like pushes, so the next position write saves them.
   */
  emptiedSpots(canvasId: string, model: FrameModel, nodes: readonly Node[]): Map<string, Point>;
  /** Remember the frames a render of `canvasId` drew at `rects`, with the stored `nodes` they came from. */
  rememberFrames(
    canvasId: string,
    model: FrameModel,
    nodes: readonly Node[],
    rects: ReadonlyMap<string, Box>,
  ): void;
  /**
   * Where each node is drawn, for the nodes whose drawn spot isn't stored: a pushed spot that
   * differs from `position`, else the displayed spot of a node without one. Ghosts never included.
   */
  pinnable(canvasId: string, canvas: Canvas): Map<string, { x: number; y: number }>;
}

function without<V>(map: Map<string, V>, key: string): Map<string, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

/** Same ids at the same spots; a missing map counts as empty. */
function samePositions(a: Positions | undefined, b: Positions | undefined): boolean {
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  for (const [id, p] of a ?? []) {
    const q = b?.get(id);
    if (!q || q.x !== p.x || q.y !== p.y) return false;
  }
  return true;
}

/** The auto-placement results, displayed and pushed spots of one open project. */
export function createPlacementStore(session: Session): StoreApi<PlacementStoreState> {
  /** Key of the run currently computing for each canvas. Internal coordination, not reactive state. */
  const inFlight = new Map<string, string>();
  // Clearing orphans every run in flight, as reset() does: a result that lands after dispose is dropped.
  session.own(() => inFlight.clear());

  /**
   * canvasId → what each frame zone last showed this session. Read while rendering and written after,
   * so not reactive state; a different project opened starts without it.
   */
  const frameMemory = new Map<string, ReadonlyMap<string, FrameMemory>>();

  return createStore<PlacementStoreState>()((set, get) => ({
    results: new Map(),
    displayed: new Map(),
    pushed: new Map(),

    ensure(canvasId, input) {
      if (session.disposed) return;
      const key = placementKey(input);
      if (key === null) {
        inFlight.delete(canvasId); // orphan any outstanding run
        // Results stay: placement is a pure function of its key, so an undo that
        // brings the same key back can reuse the cached positions.
        set((s) => ({ displayed: without(s.displayed, canvasId) }));
        return;
      }
      if (get().results.get(canvasId)?.key === key) {
        // Already current: orphan any outstanding run so it cannot overwrite this result.
        inFlight.delete(canvasId);
        return;
      }
      if (inFlight.get(canvasId) === key) return;

      inFlight.set(canvasId, key);
      const store = (positions: Positions) => {
        if (inFlight.get(canvasId) !== key) return;
        inFlight.delete(canvasId);
        set((s) => ({ results: new Map(s.results).set(canvasId, { key, positions }) }));
      };

      placeUnpositioned(input).then(store, (err) => {
        if (inFlight.get(canvasId) !== key) return;
        console.error('Auto-placement failed; using a grid layout instead.', err);
        store(gridPlacement(input));
      });
    },

    reset() {
      inFlight.clear();
      frameMemory.clear();
      set({ results: new Map(), displayed: new Map(), pushed: new Map() });
      session.nodeSize.getState().reset();
    },

    emptiedSpots(canvasId, model, nodes) {
      return emptiedSpots(model, nodes, frameMemory.get(canvasId));
    },

    rememberFrames(canvasId, model, nodes, rects) {
      frameMemory.set(
        canvasId,
        rememberFrames(model, nodes, rects, frameMemory.get(canvasId) ?? new Map()),
      );
    },

    setDisplayed(canvasId, positions) {
      if (samePositions(get().displayed.get(canvasId), positions)) return;
      set((s) => ({ displayed: new Map(s.displayed).set(canvasId, positions) }));
    },

    setPushed(canvasId, positions) {
      if (samePositions(get().pushed.get(canvasId), positions)) return;
      set((s) => ({
        pushed:
          positions.size === 0
            ? without(s.pushed, canvasId)
            : new Map(s.pushed).set(canvasId, positions),
      }));
    },

    pinnable(canvasId, canvas) {
      const shown = get().displayed.get(canvasId);
      const pushed = get().pushed.get(canvasId);
      const out = new Map<string, { x: number; y: number }>();
      for (const n of canvas.nodes ?? []) {
        if (n.id.startsWith(GHOST_PREFIX)) continue;
        const push = pushed?.get(n.id);
        if (push && (!n.position || n.position.x !== push.x || n.position.y !== push.y)) {
          out.set(n.id, push);
          continue;
        }
        const p = n.position ? undefined : shown?.get(n.id);
        if (p) out.set(n.id, p);
      }
      return out;
    },
  }));
}

export const usePlacementStore = sessionStore('placement');
