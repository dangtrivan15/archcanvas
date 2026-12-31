import { useReactFlow } from '@xyflow/react';
import { useSession } from '@/session';
import { viewOf } from '@/store/combinedCanvas';
import { prefersReducedMotion } from '@/lib/motion';
import { finishCanvasChange, NAV_TWEEN_MS, navTweenMs, startCanvasChange } from '@/lib/canvasChange';
import { DEFAULT_VIEWPORT, resolveArrivalAction } from '../autoFitAction';

/**
 * The canvas's and the breadcrumb's navigation. Each takes the session's one canvas-change lock (lib/canvasChange),
 * which a walk step, a reveal and a plain move from a link or a list (the status bar, the palette, an unavailable
 * canvas's way back) share: it saves the view it leaves, and a navigation started while another holds the lock is
 * ignored, where those others wait for it.
 */
export function useCanvasNavigation() {
  const reactFlow = useReactFlow();
  const session = useSession();

  const restoreOrFitView = () => {
    const canvasId = session.navigation.getState().currentCanvasId;
    const saved = session.navigation.getState().getSavedViewport(canvasId);
    // Read from the store: ReactFlow still holds the nodes of the canvas just left. Nodes a pending
    // base will bring do not count: the canvas's own fit frames them when they arrive.
    const hasNodes = (viewOf(session, canvasId)?.nodes?.length ?? 0) > 0;
    const action = resolveArrivalAction(saved, hasNodes);
    const duration = navTweenMs();
    if (action.type === 'restoreViewport') reactFlow.setViewport(action.viewport, { duration });
    else if (action.type === 'defaultView') reactFlow.setViewport(DEFAULT_VIEWPORT, { duration });
    else reactFlow.fitView({ duration });
  };

  /** Saves the view, runs `leave` for `leaveMs`, switches canvas, then restores; ignored while another holds the lock. */
  const navigate = (leave: (() => void) | null, leaveMs: number, switchCanvas: () => void) => {
    if (!startCanvasChange(session, () => reactFlow.getViewport())) return;
    // Reduced motion (R6): no transitional zoom, and no wait for one.
    const reduced = prefersReducedMotion();
    if (!reduced) leave?.();
    // The lock is released even if the switch throws: held, it would ignore every navigation after it.
    setTimeout(() => {
      try {
        switchCanvas();
        restoreOrFitView();
      } finally {
        finishCanvasChange(session, navTweenMs());
      }
    }, reduced ? 0 : leaveMs);
  };

  const zoomOut = () => {
    reactFlow.setViewport({ x: 0, y: 0, zoom: 0.5 }, { duration: NAV_TWEEN_MS });
  };

  const diveIn = (refNodeId: string, position?: { x: number; y: number }) => {
    const zoomTowardNode = position
      ? () => {
          reactFlow.setViewport(
            { x: -position.x * 2, y: -position.y * 2, zoom: 2 },
            { duration: NAV_TWEEN_MS },
          );
        }
      : null;
    navigate(zoomTowardNode, position ? NAV_TWEEN_MS : 0, () => session.navigation.getState().diveIn(refNodeId));
  };

  const goUp = () => {
    if (session.navigation.getState().breadcrumb.length <= 1) return; // already at root
    navigate(zoomOut, NAV_TWEEN_MS, () => session.navigation.getState().goUp());
  };

  const goToBreadcrumb = (index: number) => {
    const { breadcrumb } = session.navigation.getState();
    if (index < 0 || index >= breadcrumb.length) return;
    navigate(zoomOut, NAV_TWEEN_MS, () => session.navigation.getState().goToBreadcrumb(index));
  };

  const goToRoot = () => {
    if (session.navigation.getState().breadcrumb.length <= 1) return; // already at root
    navigate(zoomOut, NAV_TWEEN_MS, () => session.navigation.getState().goToRoot());
  };

  return { diveIn, goUp, goToBreadcrumb, goToRoot };
}
