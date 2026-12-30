import { sendToCanvas, type Session, type ViewFocus } from '@/session';
import { viewportDuration } from '@/lib/motion';

/**
 * Centres `focus` on its canvas. `arriving`: the caller has just moved to that canvas, so its own arrival fit, which
 * waits for the canvas to be measured, frames the target in place of the whole canvas or the view saved for it (a
 * fit made now would be overridden). On the canvas shown the target is framed now; a target still waiting for that
 * canvas's arrival fit is replaced, so that fit frames this one, and one waiting for any other canvas is stale.
 * A walk step's target replaced this way stays the walk's, so the walk starting over still drops it.
 */
function centre(session: Session, focus: ViewFocus, arriving: boolean): void {
  if (arriving) {
    session.view.focus = focus;
    return;
  }
  const waiting = session.view.focus;
  session.view.focus = waiting?.canvasId === focus.canvasId ? { ...focus, walk: waiting.walk } : null;
  focus.fit();
}

/**
 * Navigate to `canvasId` (if not already active), select `nodeId`, and zoom
 * the canvas to it. Used by the Validation panel's click-to-reveal handler and
 * the embed's `reveal(address)` for a node.
 */
export function revealNode(session: Session, canvasId: string, nodeId: string): void {
  const arriving = canvasId !== session.navigation.getState().currentCanvasId;
  if (arriving) {
    session.navigation.getState().navigateTo(canvasId);
  }

  session.canvas.getState().selectNodes([nodeId]);

  centre(session, {
    canvasId,
    fit: () => {
      const reactFlow = session.view.reactFlow;
      // A node gone by the time its canvas arrives (new files dropped it) would be a fit of nothing: the most zoom
      // on the origin. The whole canvas is fitted instead.
      if (reactFlow?.getNode(nodeId)) {
        reactFlow.fitView({ nodes: [{ id: nodeId }], duration: viewportDuration(400), padding: 0.3 });
      } else {
        sendToCanvas(session, { type: 'fit-view' });
      }
    },
  }, arriving);
}

/**
 * Navigate to `canvasId` (if not already active) and fit the whole canvas, as the canvas's fit-view command does:
 * a canvas arrived at this way is fitted, not restored to the view saved for it. Used by the embed's
 * `reveal(address)` for a canvas.
 */
export function revealCanvas(session: Session, canvasId: string): void {
  const arriving = canvasId !== session.navigation.getState().currentCanvasId;
  if (arriving) session.navigation.getState().navigateTo(canvasId);
  centre(session, { canvasId, fit: () => void sendToCanvas(session, { type: 'fit-view' }) }, arriving);
}
