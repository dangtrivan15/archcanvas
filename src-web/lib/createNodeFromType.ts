import type { Node } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import { createInFrames } from '@/store/frameWrites';
import { defaultJobOf } from '@/core/graph/jobs';
import type { Session } from '@/session';

/**
 * Compute a default position at the center of the current viewport
 * with a small random offset so rapid consecutive adds don't stack.
 */
function viewportCenterPosition(session: Session): { x: number; y: number } {
  const { reactFlow: rf, canvasElement: el } = session.view;

  if (rf && el) {
    const rect = el.getBoundingClientRect();
    const screenCenter = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
    const flowCenter = rf.screenToFlowPosition(screenCenter);
    return {
      x: flowCenter.x + (Math.random() * 60 - 30),
      y: flowCenter.y + (Math.random() * 60 - 30),
    };
  }

  return { x: 0, y: 0 };
}

/**
 * Create a node from a NodeDef type key and add it to a canvas.
 * Generates a unique display name and either uses the provided position
 * or places it at the viewport center with a small random offset.
 * A stack type starts with its default job.
 * A spot inside a zone's frame asks first whether the node joins it.
 */
export function createNodeFromType(
  session: Session,
  canvasId: string,
  typeKey: string,
  position?: { x: number; y: number },
): Promise<EngineResult | null> {
  const canvas = session.file.getState().getCanvas(canvasId);

  const nodeDef = session.types.getState().resolve(typeKey);
  const baseName = nodeDef?.metadata.displayName ?? typeKey.split('/').pop() ?? 'Node';

  const sameTypeCount = (canvas?.data.nodes ?? []).filter(
    (n) => 'type' in n && n.type === typeKey,
  ).length;
  const displayName = sameTypeCount === 0 ? baseName : `${baseName} ${sameTypeCount + 1}`;

  const finalPosition = position ?? viewportCenterPosition(session);

  const defaultJob = nodeDef ? defaultJobOf(nodeDef) : undefined;
  const newNode: Node = {
    id: `node-${crypto.randomUUID().slice(0, 8)}`,
    type: typeKey,
    displayName,
    position: finalPosition,
    ...(defaultJob ? { jobs: [defaultJob] } : {}),
  };

  return createInFrames(session, canvasId, [newNode], []);
}
