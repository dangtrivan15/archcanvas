import { createStore, type StoreApi } from 'zustand';
import type { Size } from '@/core/frames/types';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

export interface NodeSizeStoreState {
  /** canvasId → nodeId → the size ReactFlow last measured for that node. */
  sizes: Map<string, ReadonlyMap<string, Size>>;
  record(canvasId: string, entries: Iterable<[string, Size]>): void;
  /** Forget every canvas (a different project opened). */
  reset(): void;
}

/**
 * Measured node sizes, the input frames are drawn from. A canvas's map is replaced only when a
 * size in it changes: frames recompute on that new reference, and a re-measure that finds the
 * same sizes notifies nobody, so drawing frames can't loop back into measuring.
 */
export function createNodeSizeStore(_session: Session): StoreApi<NodeSizeStoreState> {
  return createStore<NodeSizeStoreState>()((set, get) => ({
    sizes: new Map(),

    record(canvasId, entries) {
      const stored = get().sizes.get(canvasId);
      let next: Map<string, Size> | undefined;
      for (const [id, size] of entries) {
        // A node not laid out yet (hidden, or mid-mount) reports nothing useful.
        if (size.width <= 0 || size.height <= 0) continue;
        const prev = (next ?? stored)?.get(id);
        if (prev && prev.width === size.width && prev.height === size.height) continue;
        next ??= new Map(stored);
        next.set(id, { width: size.width, height: size.height });
      }
      if (next) set((s) => ({ sizes: new Map(s.sizes).set(canvasId, next) }));
    },

    reset() {
      set({ sizes: new Map() });
    },
  }));
}

export const useNodeSizeStore = sessionStore('nodeSize');
