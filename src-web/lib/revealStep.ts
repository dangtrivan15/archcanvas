import type { FitViewOptions } from '@xyflow/react';
import type { Session, ViewFocus } from '@/session';
import type { DiffStep } from '@/core/diff/steps';
import { edgeRefKey } from '@/core/graph/engine';
import { viewOf } from '@/store/combinedCanvas';
import { viewportDuration } from '@/lib/motion';
import { revealInTurn } from '@/lib/canvasChange';

/** The React Flow id of a removed edge's ghost (mapRemovedEdges). */
const ghostEdgeId = (key: string) => `diff-removed-${key}`;

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** The room round the element on each side, as a fraction of the canvas (React Flow's number padding). */
const FIT_PADDING = 0.3;

/** Px along the canvas's left edge that something drawn over the canvas covers: the fit keeps the element clear of it. */
export interface RevealInset {
  left: number;
}

/**
 * Takes the canvas to a walk step's element: opens the step's canvas with its full breadcrumb, then
 * centres the element. A live element is selected; a removed one is a ghost that can't be selected,
 * so it is marked through `walkFocus` instead (and ghosts are shown if they were hidden). An `inset`
 * keeps the element out from under what covers the canvas's left edge.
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
    if (step.kind === 'node') canvas.selectNodes([step.nodeId]);
    else canvas.selectEdge(step.edge);
    diff.setWalkFocus(null);
    fitIds = () => {
      if (step.kind === 'node') return [step.nodeId];
      const edge = session.view.reactFlow?.getEdge(key);
      return edge ? [edge.source, edge.target] : [];
    };
  }

  const padding: FitViewOptions['padding'] = inset
    ? { top: FIT_PADDING, right: FIT_PADDING, bottom: FIT_PADDING, left: `${inset.left}px` }
    : FIT_PADDING;
  const focus: ViewFocus = {
    canvasId: step.canvasId,
    walk: true,
    fit: () => {
      const ids = fitIds();
      if (ids.length === 0) return;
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
