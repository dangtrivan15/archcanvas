import type { Session } from '@/session';
import { viewportDuration } from '@/lib/motion';

/**
 * Navigate to `canvasId` (if not already active), select `nodeId`, and zoom
 * the canvas to it. Used by the Validation panel's click-to-reveal handler.
 */
export function revealNode(session: Session, canvasId: string, nodeId: string): void {
  const needsNavigate = canvasId !== session.navigation.getState().currentCanvasId;
  if (needsNavigate) {
    session.navigation.getState().navigateTo(canvasId);
  }

  session.canvas.getState().selectNodes([nodeId]);

  const doFitView = () => {
    session.view.reactFlow?.fitView({ nodes: [{ id: nodeId }], duration: viewportDuration(400), padding: 0.3 });
  };

  // Defer a tick after navigation so React Flow has re-rendered the new
  // scope's nodes before we try to fit the view to one of them.
  if (needsNavigate) {
    setTimeout(doFitView, 0);
  } else {
    doFitView();
  }
}
