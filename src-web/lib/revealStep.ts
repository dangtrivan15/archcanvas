import type { Session } from '@/session';
import type { DiffStep } from '@/core/diff/steps';
import { edgeRefKey } from '@/core/graph/engine';
import { viewportDuration } from '@/lib/motion';

/** The React Flow id of a removed edge's ghost (mapRemovedEdges). */
const ghostEdgeId = (key: string) => `diff-removed-${key}`;

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Takes the canvas to a walk step's element: opens the step's canvas with its full breadcrumb, then
 * centres the element. A live element is selected; a removed one is a ghost that can't be selected,
 * so it is marked through `walkFocus` instead (and ghosts are shown if they were hidden).
 */
export function revealStep(session: Session, step: DiffStep): void {
  const nav = session.navigation.getState();
  const openIds = nav.breadcrumb.slice(1).map((entry) => entry.canvasId);
  const needsNavigate = !sameIds(openIds, step.path);
  if (needsNavigate) nav.openPath(step.path);

  const canvas = session.canvas.getState();
  const diff = session.diff.getState();
  const key = step.kind === 'edge' ? edgeRefKey(step.edge) : step.nodeId;
  let fitIds: () => string[];
  let rendersLater = needsNavigate;

  if (step.status === 'removed') {
    canvas.clearSelection();
    if (!diff.filter.showRemoved) {
      diff.setFilter({ showRemoved: true });
      rendersLater = true;
    }
    const ghostId = step.kind === 'edge' ? ghostEdgeId(key) : key;
    diff.setWalkFocus(ghostId);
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

  const fit = () => {
    const ids = fitIds();
    if (ids.length === 0) return;
    session.view.reactFlow?.fitView({ nodes: ids.map((id) => ({ id })), duration: viewportDuration(400), padding: 0.3 });
  };

  // A new canvas or a newly shown ghost is in React Flow only after a render; fit once it is.
  if (rendersLater) setTimeout(fit, 0);
  else fit();
}
