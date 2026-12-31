import type { FitViewOptions } from '@xyflow/react';
import type { Session, ViewFocus } from '@/session';
import type { DiffStep } from '@/core/diff/steps';
import { edgeRefKey } from '@/core/graph/engine';
import { viewOf } from '@/store/combinedCanvas';
import { selectionKeyOf } from '@/store/canvasStore';
import { useUiStore } from '@/store/uiStore';
import { viewportDuration } from '@/lib/motion';
import { revealInTurn } from '@/lib/canvasChange';

/** The React Flow id of a removed edge's ghost (mapRemovedEdges). */
const ghostEdgeId = (key: string) => `diff-removed-${key}`;

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** The room round the element on each side, as a fraction of the canvas (React Flow's number padding). */
const FIT_PADDING = 0.3;

/**
 * Px in from the canvas's left and top edges that something drawn over the canvas covers: the change list beside the
 * canvas covers its left edge, the change bar across a narrow canvas its top. The fit keeps the element clear of each.
 */
export interface RevealInset {
  left?: number;
  top?: number;
}

/**
 * The least canvas an inset may leave beside it, along its own axis: a third of the canvas, and never under
 * MIN_ROOM_PX. Kept clear of an inset that leaves less, the element would be squeezed into what is left, or pushed past
 * the canvas's far edge: such an inset is dropped, and the element is centred in the whole canvas.
 */
const MIN_ROOM_SHARE = 1 / 3;
const MIN_ROOM_PX = 120;

/**
 * The least room, in px, an inset may leave beside it on a canvas `length` px long along the inset's axis. What covers
 * the canvas and may grow (the change list's sheet) stops short of it, so its inset is always kept.
 */
export const minRoomPx = (length: number): number => Math.max(length * MIN_ROOM_SHARE, MIN_ROOM_PX);

/**
 * The fit's padding: FIT_PADDING on each side, but an inset's px on a side it covers, where it leaves room. Judged by
 * the canvas's size as the fit runs. A canvas not laid out yet has no size to judge by, and keeps the inset as given.
 * A dropped inset leaves the element centred in the whole canvas, which may be under the cover. The change list's sheet
 * stops short of the room this keeps, so only a canvas too short for the bar, or for the bar and one row of the sheet
 * (ChangeList), drops one.
 */
function fitPadding(session: Session, inset: RevealInset | undefined): FitViewOptions['padding'] {
  const canvas = session.view.canvasElement;
  const kept = (px: number | undefined, length: number) =>
    px !== undefined && (length === 0 || length - px >= minRoomPx(length)) ? px : undefined;
  const left = kept(inset?.left, canvas?.offsetWidth ?? 0);
  const top = kept(inset?.top, canvas?.offsetHeight ?? 0);
  if (left === undefined && top === undefined) return FIT_PADDING;
  return {
    top: top === undefined ? FIT_PADDING : `${top}px`,
    right: FIT_PADDING,
    bottom: FIT_PADDING,
    left: left === undefined ? FIT_PADDING : `${left}px`,
  };
}

/**
 * Takes the canvas to a walk step's element: opens the step's canvas with its full breadcrumb, then
 * centres the element. A live element is selected; a removed one is a ghost that can't be selected,
 * so it is marked through `walkFocus` instead (and ghosts are shown if they were hidden). Below the
 * breakpoint, the details panel over the canvas closes at each step, whatever it shows: the change list
 * already shows the step's why line and field changes, and the panel would hide the step. The live
 * selection is recorded as the walk's (session.view.walkSelection), so the panel does not open again
 * for it. A tap on the element opens it (Canvas). An `inset` keeps the element out from under what
 * covers the canvas's left or top edge, where that leaves the canvas room.
 *
 * A step on a canvas the view has not been framed for (session.view.framedCanvasId: the canvas just
 * opened, or the one shown while its own fit is still to run) is centred by that canvas's arrival fit,
 * which runs once the canvas is measured and would otherwise frame the whole canvas over this one: the
 * step is left on `session.view` for it. A step on the canvas framed is centred now, and left there
 * too, for a fit still to come there (one re-armed by the project's own types arriving).
 *
 * A step on another canvas takes the canvas-change lock as a dive does: it saves the view it leaves,
 * so a return there restores it, and waits while a dive, a breadcrumb jump or another step holds it.
 * One that waits is dropped if, by the time it would run, the walk has started over or ended (new
 * steps or notes: the list has it chosen no more) or its canvas is gone.
 */
export function revealStep(session: Session, step: DiffStep, inset?: RevealInset): void {
  const move = () => {
    const nav = session.navigation.getState();
    return nav.currentCanvasId === step.canvasId ? null : () => nav.openPath(step.path);
  };
  const { steps, changeNotes } = session.diff.getState();
  const wanted = () => {
    const walk = session.diff.getState();
    return walk.steps === steps && walk.changeNotes === changeNotes && viewOf(session, step.canvasId) !== undefined;
  };
  revealInTurn(session, move, () => showStep(session, step, inset), wanted);
}

function showStep(session: Session, step: DiffStep, inset: RevealInset | undefined): void {
  const nav = session.navigation.getState();
  const openIds = nav.breadcrumb.slice(1).map((entry) => entry.canvasId);
  // The step's canvas shown by another path (a reveal's short breadcrumb): the canvas stays, and only the breadcrumb
  // becomes the step's, so no view is saved and the lock is not taken.
  if (!sameIds(openIds, step.path)) nav.openPath(step.path);
  const arriving = session.view.framedCanvasId !== step.canvasId;
  // Closed here, not where the panel watches the selection: a step to what is selected already changes no selection.
  const ui = useUiStore.getState();
  if (ui.rightPanelOverlay && ui.rightOverlayOpen) ui.setRightOverlayOpen(false);

  const canvas = session.canvas.getState();
  const diff = session.diff.getState();
  const key = step.kind === 'edge' ? edgeRefKey(step.edge) : step.nodeId;
  let fitIds: () => string[];
  let ghostsShown = false;

  if (step.status === 'removed') {
    canvas.clearSelection();
    if (!diff.filter.showRemoved) {
      diff.setFilter({ showRemoved: true });
      ghostsShown = true;
    }
    const ghostId = step.kind === 'edge' ? ghostEdgeId(key) : key;
    diff.setWalkFocus({ canvasId: step.canvasId, id: ghostId });
    fitIds = () => {
      if (step.kind === 'node') return [ghostId];
      const edge = session.view.reactFlow?.getEdge(ghostId);
      return edge ? [edge.source, edge.target] : [];
    };
  } else {
    // Recorded before the selection is made: whatever hears the selection change, at once or in the render it sets
    // off, finds it the walk's.
    const nodes = step.kind === 'node' ? [step.nodeId] : [];
    const edges = step.kind === 'edge' ? [key] : [];
    session.view.walkSelection = selectionKeyOf({ selectedNodeIds: new Set(nodes), selectedEdgeKeys: new Set(edges) });
    if (step.kind === 'node') canvas.selectNodes([step.nodeId]);
    else canvas.selectEdge(step.edge);
    diff.setWalkFocus(null);
    fitIds = () => {
      if (step.kind === 'node') return [step.nodeId];
      const edge = session.view.reactFlow?.getEdge(key);
      return edge ? [edge.source, edge.target] : [];
    };
  }

  const focus: ViewFocus = {
    canvasId: step.canvasId,
    walk: true,
    fit: () => {
      const ids = fitIds();
      if (ids.length === 0) return;
      const padding = fitPadding(session, inset);
      session.view.reactFlow?.fitView({ nodes: ids.map((id) => ({ id })), duration: viewportDuration(400), padding });
    },
  };
  // The latest step replaces any focus still waiting, so a fit left by an earlier step never moves the view.
  session.view.focus = focus;
  if (arriving) return;
  // A newly shown ghost is in React Flow only after a render: framed a tick later, unless a later step has replaced it.
  if (ghostsShown) {
    setTimeout(() => {
      if (session.view.focus === focus) focus.fit();
    }, 0);
  } else {
    focus.fit();
  }
}
