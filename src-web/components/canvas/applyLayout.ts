import type { Point } from '@/core/frames/types';
import type { Session } from '@/session';
import { commitMoves } from '@/store/frameWrites';
import { GHOST_NODE_PREFIX } from './layoutInput';

/**
 * Writes laid-out positions for the real nodes of one canvas as a single undo step, through the
 * frame writer: base nodes and zones drawn round their members are left as they are, and anything a
 * frame still covers is pushed out in the same step. Ghost nodes are render-only.
 */
export function applyLayout(session: Session, canvasId: string, positions: ReadonlyMap<string, { x: number; y: number }>): void {
  // Only x and y: a stored width or height stays, as the position write merges.
  const own = new Map<string, Point>();
  for (const [nodeId, p] of positions) {
    if (!nodeId.startsWith(GHOST_NODE_PREFIX)) own.set(nodeId, { x: p.x, y: p.y });
  }
  commitMoves(session, canvasId, own);
}
