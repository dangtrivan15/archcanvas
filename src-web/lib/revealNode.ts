import { sendToCanvas, type Session, type ViewFocus } from '@/session';
import { viewOf } from '@/store/combinedCanvas';
import { viewportDuration } from '@/lib/motion';
import { revealInTurn } from '@/lib/canvasChange';

/**
 * Centres `focus` on its canvas. On a canvas the view has not been framed for (session.view.framedCanvasId) the
 * target is left for that canvas's arrival fit, which waits for the canvas to be measured and frames it in place of
 * the whole canvas or the view saved for it (a fit made now would be framed over): the canvas just moved to, one the
 * navigation store already names but React has yet to draw, or the canvas shown while its own fit is still to run.
 * On the canvas framed the target is framed now; a target still waiting for that canvas is replaced, so a fit that
 * comes later frames this one, and one waiting for any other canvas is stale. A walk step's target replaced this way
 * stays the walk's, so the walk starting over still drops it. On a canvas framed only until its base arrives
 * (session.view.awaitingBase), the target is kept too, for the fit that follows the base.
 */
function centre(session: Session, focus: ViewFocus): void {
  const { view } = session;
  if (view.framedCanvasId !== focus.canvasId) {
    view.focus = focus;
    return;
  }
  const waiting = view.focus?.canvasId === focus.canvasId ? view.focus : null;
  view.focus = waiting ? { ...focus, walk: waiting.walk } : view.awaitingBase ? focus : null;
  focus.fit();
}

/** The canvas change a reveal on `canvasId` needs: none when the navigation store already names that canvas. */
function moveTo(session: Session, canvasId: string): (() => void) | null {
  if (canvasId === session.navigation.getState().currentCanvasId) return null;
  return () => session.navigation.getState().navigateTo(canvasId);
}

/**
 * Navigate to `canvasId` (if not already active), select `nodeId`, and zoom
 * the canvas to it. Used by the Validation panel's click-to-reveal handler and
 * the embed's `reveal(address)` for a node. A move to another canvas takes the
 * canvas-change lock as a dive does, and waits while another change holds it;
 * one that waits is dropped if the node is gone from what its canvas shows by
 * the time it would run (new files took it away).
 */
export function revealNode(session: Session, canvasId: string, nodeId: string): void {
  const wanted = () => viewOf(session, canvasId)?.nodes?.some((n) => n.id === nodeId) ?? false;
  revealInTurn(
    session,
    () => moveTo(session, canvasId),
    () => {
      session.canvas.getState().selectNodes([nodeId]);
      centre(session, {
        canvasId,
        fit: () => {
          const reactFlow = session.view.reactFlow;
          // A node gone by the time its canvas arrives (new files dropped it) would be a fit of nothing: the most
          // zoom on the origin. The whole canvas is fitted instead.
          if (reactFlow?.getNode(nodeId)) {
            reactFlow.fitView({ nodes: [{ id: nodeId }], duration: viewportDuration(400), padding: 0.3 });
          } else {
            sendToCanvas(session, { type: 'fit-view' });
          }
        },
      });
    },
    wanted,
  );
}

/**
 * Navigate to `canvasId` (if not already active) and fit the whole canvas, as the canvas's fit-view command does:
 * a canvas arrived at this way is fitted, not restored to the view saved for it. Used by the embed's
 * `reveal(address)` for a canvas. Takes the canvas-change lock as revealNode does; one that waits is dropped if
 * the canvas is gone by then.
 */
export function revealCanvas(session: Session, canvasId: string): void {
  revealInTurn(
    session,
    () => moveTo(session, canvasId),
    () => centre(session, { canvasId, fit: () => void sendToCanvas(session, { type: 'fit-view' }) }),
    () => viewOf(session, canvasId) !== undefined,
  );
}
