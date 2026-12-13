import type { Canvas, Edge, Node } from '@/types';
import { placeUnpositioned, type PlacementInput } from '@/core/layout/placement';
import { isBaseNode, type Combined } from '@/core/graph/combined';
import type { GhostLayoutEdge, GhostLayoutNode, LayoutGroup } from '@/core/layout/elk';
import type { FrameModel } from '@/core/frames/types';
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
 * - Zones (`layoutGroupsOf`) are kept only as far as they and their members are nodes of this
 *   canvas, and only when any are left, so a canvas without zones keeps its input and key. So are
 *   the zones drawn round members (`framedZonesOf`).
 */
export function buildLayoutInput(
  canvas: Canvas,
  canvasId: string,
  breadcrumb: readonly unknown[],
  parentEdges: Edge[],
  groups: readonly LayoutGroup[] = [],
  framed: readonly string[] = [],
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
  const nodeIds = new Set<string>((canvas.nodes ?? []).map((n) => n.id));
  const known = new Set<string>(nodeIds);
  for (const g of ghostNodes) known.add(g.id);
  const edges = remapCrossScopeEdgesForLayout(canvas.edges ?? []).filter(
    (e) => known.has(e.from.node) && known.has(e.to.node),
  );

  const onCanvas = new Map<string, LayoutGroup>();
  for (const g of groups) {
    if (!onCanvas.has(g.id) && nodeIds.has(g.id)) onCanvas.set(g.id, g);
  }
  const kept = [...onCanvas.values()].map(({ id, members, parent }): LayoutGroup => ({
    id,
    members: members.filter((m) => nodeIds.has(m)),
    ...(parent !== undefined && onCanvas.has(parent) && { parent }),
  }));

  const framedHere = framed.filter((id) => nodeIds.has(id));

  return {
    canvas: { ...canvas, edges },
    ghostNodes,
    ghostEdges: ghostEdges.filter((e) => known.has(e.source) && known.has(e.target)),
    ...(kept.length > 0 && { groups: kept }),
    ...(framedHere.length > 0 && { framed: framedHere }),
  };
}

/**
 * The zones a canvas draws round members (`PlacementInput.framed`), from its frame model.
 * With `isMember`, a zone counts only when one of its members passes (the base's own members, for
 * the base-alone placement).
 */
export function framedZonesOf(model: FrameModel | undefined, isMember?: (id: string) => boolean): string[] {
  if (!model) return [];
  return [...model.frames.values()]
    .filter((z) => (isMember ? z.members.some(isMember) : z.members.length > 0))
    .map((z) => z.id);
}

/**
 * The zones Auto Layout lays out as boxes: one per frame, in the model's order. A frame lists the
 * zones nested in it, and two frames can list one node, but ELK needs a tree. So each node goes in
 * one zone, its innermost (a node two unrelated zones list, in the first), and a nested zone is
 * placed only through `parent`.
 */
export function layoutGroupsOf(model: FrameModel | undefined): LayoutGroup[] {
  if (!model) return [];
  const home = (id: string): string | undefined => {
    const zones = model.memberOf.get(id) ?? [];
    if (model.conflicts.has(id)) return zones[0];
    let inner: string | undefined;
    for (const z of zones) {
      if (inner === undefined || (model.frames.get(z)?.depth ?? 0) > (model.frames.get(inner)?.depth ?? 0)) inner = z;
    }
    return inner;
  };
  return [...model.frames.values()].map((zone) => ({
    id: zone.id,
    members: zone.members.filter((id) => !model.frames.has(id) && home(id) === zone.id),
    parent: zone.parent,
  }));
}

type Positions = ReadonlyMap<string, { x: number; y: number }>;

/** `n` for Auto Layout to place again: without x and y, keeping its size. */
function freed<T extends Node>(n: T): T {
  if (!n.position) return n;
  const { x: _x, y: _y, ...size } = n.position;
  if (Object.keys(size).length > 0) return { ...n, position: size };
  const { position: _position, ...rest } = n;
  return rest as T;
}

/** Id of the placement entry for a base canvas laid out on its own, apart from the combined canvas's entry. */
export const baseStageId = (canvasId: string) => `base:${canvasId}`;

/**
 * The combined canvas as the placement of its added nodes sees it: every base
 * node sits at its saved (or patch) position, else the position the base gets
 * when laid out alone. `addedFree` also drops the added nodes' own x and y, so
 * all of them are laid out again at their own size.
 */
export function layoutView(
  combined: Combined,
  baseAlone: Positions | undefined,
  addedFree = false,
): Canvas {
  return {
    ...combined.canvas,
    nodes: (combined.canvas.nodes ?? []).map((n) => {
      if (isBaseNode(combined, n.id)) {
        const p = !n.position ? baseAlone?.get(n.id) : undefined;
        return p ? { ...n, position: { ...p } } : n;
      }
      return addedFree ? freed(n) : n;
    }),
  };
}

/**
 * Auto Layout of a combined canvas: positions for the nodes this project added
 * and no others, as one block below the base. An added member of a zone whose
 * base members have positions goes beside them instead. The base's layout is
 * never touched.
 */
export async function layoutAddedNodes(
  combined: Combined,
  baseCanvas: Canvas | undefined,
  canvasId: string,
  breadcrumb: readonly unknown[],
  parentEdges: Edge[],
  groups: readonly LayoutGroup[] = [],
): Promise<Map<string, { x: number; y: number }>> {
  const needsBase = (combined.canvas.nodes ?? []).some((n) => isBaseNode(combined, n.id) && !n.position);
  const baseAlone = needsBase && baseCanvas
    ? await placeUnpositioned(buildLayoutInput(baseCanvas, canvasId, breadcrumb, parentEdges, groups))
    : undefined;
  const view = layoutView(combined, baseAlone, true);
  const placed = await placeUnpositioned(buildLayoutInput(view, canvasId, breadcrumb, parentEdges, groups));
  const out = new Map<string, { x: number; y: number }>();
  for (const [id, p] of placed) {
    if (!isBaseNode(combined, id)) out.set(id, p);
  }
  return out;
}

/**
 * Auto Layout of an extending project's patch file while its base isn't ready: the
 * same as `layoutAddedNodes`, judged by the `add` rule. The entries `isBase` names
 * stay where they are drawn (their own position, else `drawn`); the rest are laid
 * out as one block below them.
 */
export async function layoutAddedEntries(
  canvas: Canvas,
  isBase: (n: Node) => boolean,
  drawn: Positions | undefined,
  canvasId: string,
  breadcrumb: readonly unknown[],
  parentEdges: Edge[],
): Promise<Map<string, { x: number; y: number }>> {
  const view: Canvas = {
    ...canvas,
    nodes: (canvas.nodes ?? []).map((n) => {
      if (!isBase(n)) return freed(n);
      const p = !n.position ? drawn?.get(n.id) : undefined;
      return p ? { ...n, position: { ...p } } : n;
    }),
  };
  const placed = await placeUnpositioned(buildLayoutInput(view, canvasId, breadcrumb, parentEdges));
  const out = new Map<string, { x: number; y: number }>();
  for (const n of canvas.nodes ?? []) {
    const p = placed.get(n.id);
    if (p && !isBase(n)) out.set(n.id, p);
  }
  return out;
}
