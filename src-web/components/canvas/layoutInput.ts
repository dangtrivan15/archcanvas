import type { Canvas, Edge } from '@/types';
import type { PlacementInput } from '@/core/layout/placement';
import type { GhostLayoutEdge, GhostLayoutNode } from '@/core/layout/elk';
import { extractInheritedEdges } from './inheritedEdges';
import { remapCrossScopeEdgesForLayout } from './layoutEdges';

export const GHOST_NODE_PREFIX = '__ghost__';

/**
 * The one place that decides what ELK sees for a canvas. Auto Layout and
 * placement of positionless nodes both call it, so they agree.
 *
 * - Cross-scope endpoints (`@refNode/child`) don't exist in the canvas's own
 *   node list and would make ELK throw, so they collapse to the ref-node.
 * - In a child canvas, inherited edges become ghost nodes and edges.
 */
export function buildLayoutInput(
  canvas: Canvas,
  canvasId: string,
  breadcrumb: readonly unknown[],
  parentEdges: Edge[],
): PlacementInput {
  const ghostNodes: GhostLayoutNode[] = [];
  const ghostEdges: GhostLayoutEdge[] = [];

  if (breadcrumb.length > 1 && parentEdges.length > 0) {
    const seen = new Set<string>();
    for (const ie of extractInheritedEdges(parentEdges, canvasId)) {
      const ghostId = `${GHOST_NODE_PREFIX}${ie.ghostEndpoint}`;
      if (!seen.has(ghostId)) {
        seen.add(ghostId);
        ghostNodes.push({ id: ghostId });
      }
      ghostEdges.push(
        ie.direction === 'outbound'
          ? { source: ie.localEndpoint, target: ghostId }
          : { source: ghostId, target: ie.localEndpoint },
      );
    }
  }

  // An edge to a node the canvas does not hold would make ELK throw for the whole canvas.
  const known = new Set<string>((canvas.nodes ?? []).map((n) => n.id));
  for (const g of ghostNodes) known.add(g.id);
  const edges = remapCrossScopeEdgesForLayout(canvas.edges ?? []).filter(
    (e) => known.has(e.from.node) && known.has(e.to.node),
  );

  return {
    canvas: { ...canvas, edges },
    ghostNodes,
    ghostEdges: ghostEdges.filter((e) => known.has(e.source) && known.has(e.target)),
  };
}
