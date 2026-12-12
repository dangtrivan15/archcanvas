import ELK, { type ElkNode, type ElkPoint } from 'elkjs/lib/elk.bundled.js';
import type { Canvas, Node, Position } from '@/types';
import type { Size } from '@/core/frames/types';
import { EMPTY_FRAME, FRAME_LABEL_BAND, FRAME_PADDING } from '@/core/frames/geometry';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LayoutOptions {
  direction?: 'horizontal' | 'vertical';
  /** Extra nodes to include in layout (e.g. ghost nodes for inherited edges) */
  ghostNodes?: GhostLayoutNode[];
  /** Extra edges to include in layout (e.g. inherited edges) */
  ghostEdges?: GhostLayoutEdge[];
  /** Zones laid out each as one box round its members, so the frame drawn round them covers no other node. */
  groups?: LayoutGroup[];
  /** Measured node sizes, used only with groups: a member's frame must fit the box ELK keeps for its zone. */
  sizes?: ReadonlyMap<string, Size>;
}

/**
 * A zone laid out as one box round `members`, the nodes placed directly in it. ELK needs a tree, so
 * nesting comes only from `parent`, and a member that is itself a group is skipped.
 */
export interface LayoutGroup {
  id: string;
  members: string[];
  parent?: string;
}

export interface GhostLayoutNode {
  id: string;
  width?: number;
  height?: number;
}

export interface GhostLayoutEdge {
  source: string;
  target: string;
}

export interface EdgeRoute {
  points: Array<{ x: number; y: number }>;
}

export interface LayoutResult {
  positions: Map<string, Position>;
  edgeRoutes: Map<string, EdgeRoute>;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_NODE_WIDTH = 200;
const DEFAULT_NODE_HEIGHT = 100;
const GHOST_NODE_WIDTH = 150;
const GHOST_NODE_HEIGHT = 40;
/** A frame's own padding, so the box ELK keeps for a zone is the frame the canvas draws round its members. */
const GROUP_PADDING = `[top=${FRAME_LABEL_BAND},left=${FRAME_PADDING},bottom=${FRAME_PADDING},right=${FRAME_PADDING}]`;

/** The layered layout's options. ELK reads spacing per level, so every zone's box repeats them. */
function layeredOptions(direction: 'RIGHT' | 'DOWN'): Record<string, string> {
  return {
    'elk.algorithm': 'layered',
    'elk.direction': direction,
    'elk.layered.spacing.nodeNodeBetweenLayers': '180',
    'elk.spacing.nodeNode': '80',
    'elk.spacing.edgeLabel': '20',
    'elk.layered.spacing.edgeNodeBetweenLayers': '40',
    'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
    'elk.edgeRouting': 'ORTHOGONAL',
    'elk.spacing.edgeEdge': '20',
    'elk.layered.spacing.edgeEdgeBetweenLayers': '20',
  };
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

/** The groups that are nodes of the canvas, by id; of a repeated id, the first. */
function keptGroups(groups: readonly LayoutGroup[], nodeIds: ReadonlySet<string>): Map<string, LayoutGroup> {
  const kept = new Map<string, LayoutGroup>();
  for (const g of groups) if (nodeIds.has(g.id) && !kept.has(g.id)) kept.set(g.id, g);
  return kept;
}

function treeOf(kept: ReadonlyMap<string, LayoutGroup>, nodeIds: ReadonlySet<string>): Map<string, string> {
  const tree = new Map<string, string>();
  for (const g of kept.values()) {
    for (const m of g.members) if (nodeIds.has(m) && !kept.has(m) && !tree.has(m)) tree.set(m, g.id);
  }
  for (const g of kept.values()) {
    const seen = new Set([g.id]);
    let p = g.parent;
    while (p !== undefined && kept.has(p) && !seen.has(p)) {
      seen.add(p);
      p = kept.get(p)!.parent;
    }
    const loops = p !== undefined && seen.has(p);
    if (!loops && g.parent !== undefined && kept.has(g.parent)) tree.set(g.id, g.parent);
  }
  return tree;
}

/**
 * The group each of `nodeIds` is laid out in; an id laid out at the top level has no entry. Only
 * groups that are nodes of the canvas count. A node goes in the first group listing it. A group goes
 * in its parent only when following parents from it reaches the top: groups whose parents loop would
 * make no tree at all, so they are laid out at the top instead.
 */
export function groupTree(groups: readonly LayoutGroup[], nodeIds: ReadonlySet<string>): Map<string, string> {
  return treeOf(keptGroups(groups, nodeIds), nodeIds);
}

// ---------------------------------------------------------------------------
// computeLayout
// ---------------------------------------------------------------------------

/**
 * Runs the ELK layered layout algorithm on a Canvas and returns computed
 * node positions as a Map<nodeId, Position>.
 *
 * Pure function — no side effects, no React dependency.
 */
export async function computeLayout(
  canvas: Canvas,
  options?: LayoutOptions,
): Promise<LayoutResult> {
  const nodes = canvas.nodes ?? [];
  const edges = canvas.edges ?? [];

  const direction = options?.direction === 'vertical' ? 'DOWN' : 'RIGHT';

  const elk = new ELK();

  const nodeIds = new Set(nodes.map((n) => n.id));
  const kept = keptGroups(options?.groups ?? [], nodeIds);
  const tree = treeOf(kept, nodeIds);
  // A group with anything laid out in it is a box round its members; one without is a node like any other.
  const compounds = new Set(tree.values());
  const sizes = kept.size > 0 ? options?.sizes : undefined;

  // A measured size never shrinks a node below its stored or default size, so a canvas whose nodes
  // fit the default lays out as placement lays it out.
  const sizeOf = (node: Node) => {
    const width = node.position?.width ?? DEFAULT_NODE_WIDTH;
    const height = node.position?.height ?? DEFAULT_NODE_HEIGHT;
    const measured = sizes?.get(node.id);
    return measured
      ? { width: Math.max(measured.width, width), height: Math.max(measured.height, height) }
      : { width, height };
  };

  const boxes = new Map<string, ElkNode>(
    [...compounds].map((id) => [
      id,
      { id, layoutOptions: { ...layeredOptions(direction), 'elk.padding': GROUP_PADDING }, children: [] },
    ]),
  );
  const children: ElkNode[] = [];
  for (const node of nodes) {
    const parent = tree.get(node.id);
    const into = parent === undefined ? children : boxes.get(parent)!.children!;
    into.push(boxes.get(node.id) ?? { id: node.id, ...(kept.has(node.id) ? EMPTY_FRAME : sizeOf(node)) });
  }

  // Add ghost nodes for layout participation
  if (options?.ghostNodes) {
    for (const ghost of options.ghostNodes) {
      children.push({
        id: ghost.id,
        width: ghost.width ?? GHOST_NODE_WIDTH,
        height: ghost.height ?? GHOST_NODE_HEIGHT,
      });
    }
  }

  const elkEdges = edges.map((edge, idx) => ({
    id: `edge-${idx}`,
    sources: [edge.from.node],
    targets: [edge.to.node],
  }));

  // Add ghost edges for layout participation
  if (options?.ghostEdges) {
    for (let i = 0; i < options.ghostEdges.length; i++) {
      const ge = options.ghostEdges[i];
      elkEdges.push({
        id: `ghost-edge-${i}`,
        sources: [ge.source],
        targets: [ge.target],
      });
    }
  }

  // The canvas draws a zone's frame round its members whatever an edge between them says, so such an
  // edge carries nothing for the layout; left out, the result doesn't hang on how ELK routes it from the border.
  const inside = (id: string, group: string) => {
    for (let p = tree.get(id); p !== undefined; p = tree.get(p)) if (p === group) return true;
    return false;
  };
  const ownBorder = (a: string, b: string) => (compounds.has(a) && inside(b, a)) || (compounds.has(b) && inside(a, b));

  const graph = {
    id: 'root',
    // Edges between levels are laid out only when the whole tree is laid out at once.
    layoutOptions: kept.size > 0
      ? { ...layeredOptions(direction), 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' }
      : layeredOptions(direction),
    children,
    edges: elkEdges.filter((e) => !ownBorder(e.sources[0], e.targets[0])),
  };

  const result = await elk.layout(graph);

  const originals = new Map<string, Node>();
  for (const node of nodes) if (!originals.has(node.id)) originals.set(node.id, node);
  const positions = new Map<string, Position>();
  const origins = new Map<string, ElkPoint>();

  // ELK places each child relative to its parent's box. A zone with members gets no position: its
  // frame is drawn round them.
  const readBack = (parent: ElkNode, origin: ElkPoint) => {
    for (const child of parent.children ?? []) {
      if (child.x === undefined || child.y === undefined) continue;
      const at = { x: origin.x + child.x, y: origin.y + child.y };
      if (compounds.has(child.id)) {
        origins.set(child.id, at);
        readBack(child, at);
        continue;
      }
      const original = originals.get(child.id);
      positions.set(child.id, {
        x: at.x,
        y: at.y,
        width: original?.position?.width,
        height: original?.position?.height,
      });
    }
  };
  readBack(result, { x: 0, y: 0 });

  const edgeRoutes = new Map<string, EdgeRoute>();

  for (const edge of result.edges ?? []) {
    const src = (edge as { sources?: string[] }).sources?.[0];
    const tgt = (edge as { targets?: string[] }).targets?.[0];
    const sections = (edge as { sections?: Array<{
      startPoint: { x: number; y: number };
      endPoint: { x: number; y: number };
      bendPoints?: Array<{ x: number; y: number }>;
    }> }).sections;

    if (src && tgt && sections && sections.length > 0) {
      const section = sections[0];
      // A route's points are relative to the box of the edge's container.
      const origin = origins.get((edge as { container?: string }).container ?? '') ?? { x: 0, y: 0 };
      const points: Array<{ x: number; y: number }> = [
        section.startPoint,
        ...(section.bendPoints ?? []),
        section.endPoint,
      ].map((p) => ({ x: origin.x + p.x, y: origin.y + p.y }));
      edgeRoutes.set(`${src}->${tgt}`, { points });
    }
  }

  return { positions, edgeRoutes };
}
