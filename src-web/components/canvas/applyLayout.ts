import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { GHOST_NODE_PREFIX } from './layoutInput';

/** Writes laid-out positions for the real nodes of one canvas as a single undo step. Ghost nodes are render-only. */
export function applyLayout(canvasId: string, positions: ReadonlyMap<string, { x: number; y: number }>): void {
  const gs = useGraphStore.getState();
  const hs = useHistoryStore.getState();
  hs.beginBatch();
  try {
    for (const [nodeId, position] of positions) {
      if (!nodeId.startsWith(GHOST_NODE_PREFIX)) gs.updateNodePosition(canvasId, nodeId, position);
    }
  } finally {
    hs.commitBatch();
  }
}
