import type { Viewport } from '@/store/navigationStore';
import type { BaseStatus } from '@/store/baseStore';
import type { RegistryStatus } from '@/store/registryStore';

// ---------------------------------------------------------------------------
// Auto-fit decision logic — pure function for testability
// ---------------------------------------------------------------------------

export type AutoFitAction =
  | { type: 'skip' }
  | { type: 'fitView' }
  | { type: 'restoreViewport'; viewport: Viewport };

/**
 * Determines what viewport action to take when the Canvas first mounts.
 *
 * This is the single source of truth for the auto-fit decision. The Canvas
 * effect calls this and blindly executes the result.
 *
 * @param hasFitted        Whether auto-fit has already fired this mount cycle
 * @param nodeCount        Current number of nodes in the canvas
 * @param mountedWithNodes Whether nodes were present when the component first
 *                         mounted — `true` means nodes came from project load
 *                         (Canvas mounts after store is populated), `false`
 *                         means the canvas mounted empty and nodes appeared
 *                         later via interactive creation.
 * @param savedViewport    Previously saved viewport for this canvas (set by
 *                         dive-in / go-up navigation)
 * @param allAutoPlaced    Every node drawn got its position from auto-placement.
 *                         Such nodes appear on their own (an agent wrote them), so
 *                         the canvas is framed even though it mounted empty.
 */
export function resolveAutoFitAction(
  hasFitted: boolean,
  nodeCount: number,
  mountedWithNodes: boolean,
  savedViewport: Viewport | undefined,
  allAutoPlaced = false,
): AutoFitAction {
  // Already fired once this mount — don't interfere with user panning
  if (hasFitted) return { type: 'skip' };

  // No nodes to frame
  if (nodeCount === 0) return { type: 'skip' };

  // Component mounted with an empty canvas — nodes appeared later via
  // interactive creation (addNode). Don't auto-fit or the viewport would
  // jump and zoom unexpectedly.
  if (!mountedWithNodes && !allAutoPlaced) return { type: 'skip' };

  // A previous navigation (dive-in / go-up) saved a viewport for this
  // canvas — restore it for a seamless back-and-forth experience.
  if (savedViewport) return { type: 'restoreViewport', viewport: savedViewport };

  // Fresh canvas with nodes loaded from disk — fit everything into view.
  return { type: 'fitView' };
}

/** The view of a canvas with nothing on it: where a new, empty project opens. */
export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

export type ArrivalAction =
  | { type: 'restoreViewport'; viewport: Viewport }
  | { type: 'fitView' }
  | { type: 'defaultView' };

/**
 * What navigation shows on arriving in a canvas: the view saved when it was left, else the canvas
 * framed. A canvas with nothing to frame shows the default view instead: ReactFlow holds a fit
 * until a node has been measured, so a fit there would run on the first node added, at 2x.
 */
export function resolveArrivalAction(savedViewport: Viewport | undefined, hasNodes: boolean): ArrivalAction {
  if (savedViewport) return { type: 'restoreViewport', viewport: savedViewport };
  return hasNodes ? { type: 'fitView' } : { type: 'defaultView' };
}

/**
 * An extending project's combined canvas does not exist until its base has loaded,
 * so the canvas it will show is not the one on screen yet: the fit waits for it.
 */
export function baseIsPending(extending: boolean, status: BaseStatus): boolean {
  return extending && (status === 'idle' || status === 'loading');
}

/**
 * Whether the canvas counts as "mounted with nodes" (loaded from a project, not
 * built up by hand). A pending base counts even when the patch file alone has
 * no node, because the combined canvas will arrive with the base's nodes.
 */
export function mountedWithContent(nodeCount: number, extending: boolean, status: BaseStatus): boolean {
  return nodeCount > 0 || baseIsPending(extending, status);
}

/**
 * The base became ready after the canvas mounted: the combined view replaces the
 * fallback (patch-only) one, which the earlier fit framed. It is fitted once more,
 * unless navigation saved a viewport for this canvas.
 */
export function shouldRefitForCombined(prev: BaseStatus, next: BaseStatus, savedViewport: Viewport | undefined): boolean {
  return prev !== 'ready' && next === 'ready' && !savedViewport;
}

/**
 * "Mounted with nodes" once the base has settled. A canvas that counted as content only
 * because its base was pending reverts to main's rule (mounted empty) when the base
 * settles without arriving.
 */
export function mountedWithNodesAfter(mounted: boolean, countedOnlyForBase: boolean, status: BaseStatus): boolean {
  if (countedOnlyForBase && (status === 'failed' || status === 'needs-cli' || status === 'not-saved')) return false;
  return mounted;
}

/**
 * The project's own types arrived after the canvas was drawn: the open stopped waiting for them,
 * so the opening fit framed built-in sizes. It is fitted once more, unless the person has moved
 * the viewport since. A reload of types that were already there (`ready` to `ready`) is not this.
 */
export function shouldRefitForLateTypes(prev: RegistryStatus, next: RegistryStatus, touched: boolean): boolean {
  return prev === 'loading' && next === 'ready' && !touched;
}
