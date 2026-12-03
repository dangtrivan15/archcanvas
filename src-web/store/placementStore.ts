import { create } from 'zustand';
import type { Canvas } from '@/types';
import { gridPlacement, placeUnpositioned, placementKey, type PlacementInput } from '@/core/layout/placement';

type Positions = ReadonlyMap<string, { x: number; y: number }>;

interface PlacementEntry {
  key: string;
  positions: Positions;
}

const GHOST_PREFIX = '__ghost__';

/** Key of the run currently computing for each canvas. Internal coordination, not reactive state. */
const inFlight = new Map<string, string>();

interface PlacementStoreState {
  /** canvasId → latest finished result */
  results: Map<string, PlacementEntry>;
  /** canvasId → auto-placed positions on screen now */
  displayed: Map<string, Positions>;

  /** Start placing a canvas unless its key is null or already stored or in flight. */
  ensure(canvasId: string, input: PlacementInput): void;
  setDisplayed(canvasId: string, positions: Positions): void;
  /** Forget every result and displayed position, and orphan runs in flight (a different project opened). */
  reset(): void;
  /** Displayed positions for nodes that still lack `position`; ghosts never included. */
  pinnable(canvasId: string, canvas: Canvas): Map<string, { x: number; y: number }>;
}

function without<V>(map: Map<string, V>, key: string): Map<string, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

export const usePlacementStore = create<PlacementStoreState>((set, get) => ({
  results: new Map(),
  displayed: new Map(),

  ensure(canvasId, input) {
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
    set({ results: new Map(), displayed: new Map() });
  },

  setDisplayed(canvasId, positions) {
    const stored = get().displayed.get(canvasId);
    if (stored && stored.size === positions.size) {
      let same = true;
      for (const [id, p] of positions) {
        const q = stored.get(id);
        if (!q || q.x !== p.x || q.y !== p.y) { same = false; break; }
      }
      if (same) return;
    }
    set((s) => ({ displayed: new Map(s.displayed).set(canvasId, positions) }));
  },

  pinnable(canvasId, canvas) {
    const shown = get().displayed.get(canvasId);
    const out = new Map<string, { x: number; y: number }>();
    if (!shown) return out;
    for (const n of canvas.nodes ?? []) {
      if (n.position || n.id.startsWith(GHOST_PREFIX)) continue;
      const p = shown.get(n.id);
      if (p) out.set(n.id, p);
    }
    return out;
  },
}));
