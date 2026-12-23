import { useReactFlow } from '@xyflow/react';
import { useSession } from '@/session';
import { useNavigationStore } from '@/store/navigationStore';
import { viewOf } from '@/store/combinedCanvas';
import { prefersReducedMotion, viewportDuration } from '@/lib/motion';
import { DEFAULT_VIEWPORT, resolveArrivalAction } from '../autoFitAction';

/** Length of each viewport tween: the zoom away from the canvas being left, and the restore on arrival. */
const NAV_TWEEN_MS = 300;

/** The tween length right now: 0 under reduced motion (rule R6), so the restore and the lock's wait are instant. */
const navTweenMs = () => viewportDuration(NAV_TWEEN_MS);

/**
 * One navigation at a time, shared by every component that navigates (the canvas and the breadcrumb).
 * A navigation saves the viewport it leaves; one started while a tween is still moving the viewport
 * would save a half-zoomed frame, so it is ignored until the arrival tween has finished.
 * Released by timers, not by xyflow's promises: an interrupted tween never resolves its promise.
 */
let navigationInFlight = false;

export function useCanvasNavigation() {
  const reactFlow = useReactFlow();
  const session = useSession();

  const saveCurrentViewport = () => {
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const viewport = reactFlow.getViewport();
    useNavigationStore.getState().saveViewport(canvasId, viewport);
  };

  const restoreOrFitView = () => {
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const saved = useNavigationStore.getState().getSavedViewport(canvasId);
    // Read from the store: ReactFlow still holds the nodes of the canvas just left. Nodes a pending
    // base will bring do not count: the canvas's own fit frames them when they arrive.
    const hasNodes = (viewOf(session, canvasId)?.nodes?.length ?? 0) > 0;
    const action = resolveArrivalAction(saved, hasNodes);
    const duration = navTweenMs();
    if (action.type === 'restoreViewport') reactFlow.setViewport(action.viewport, { duration });
    else if (action.type === 'defaultView') reactFlow.setViewport(DEFAULT_VIEWPORT, { duration });
    else reactFlow.fitView({ duration });
  };

  /** Saves the view, runs `leave` for `leaveMs`, switches canvas, then restores; ignored while another runs. */
  const navigate = (leave: (() => void) | null, leaveMs: number, switchCanvas: () => void) => {
    if (navigationInFlight) return;
    navigationInFlight = true;
    saveCurrentViewport();
    // Reduced motion (R6): no transitional zoom, and no wait for one.
    const reduced = prefersReducedMotion();
    if (!reduced) leave?.();
    setTimeout(() => {
      switchCanvas();
      restoreOrFitView();
      setTimeout(() => {
        navigationInFlight = false;
      }, navTweenMs());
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
    navigate(zoomTowardNode, position ? NAV_TWEEN_MS : 0, () => useNavigationStore.getState().diveIn(refNodeId));
  };

  const goUp = () => {
    if (useNavigationStore.getState().breadcrumb.length <= 1) return; // already at root
    navigate(zoomOut, NAV_TWEEN_MS, () => useNavigationStore.getState().goUp());
  };

  const goToBreadcrumb = (index: number) => {
    const { breadcrumb } = useNavigationStore.getState();
    if (index < 0 || index >= breadcrumb.length) return;
    navigate(zoomOut, NAV_TWEEN_MS, () => useNavigationStore.getState().goToBreadcrumb(index));
  };

  const goToRoot = () => {
    if (useNavigationStore.getState().breadcrumb.length <= 1) return; // already at root
    navigate(zoomOut, NAV_TWEEN_MS, () => useNavigationStore.getState().goToRoot());
  };

  return { diveIn, goUp, goToBreadcrumb, goToRoot };
}
