import type { Canvas, Node } from '@/types';
import { computeLayout, type GhostLayoutEdge, type GhostLayoutNode } from './elk';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PlacementInput {
  /** Edges must already be layout-ready (cross-scope endpoints collapsed). */
  canvas: Canvas;
  ghostNodes?: GhostLayoutNode[];
  ghostEdges?: GhostLayoutEdge[];
}

type Placed = Map<string, { x: number; y: number }>;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_NODE_WIDTH = 200;
const DEFAULT_NODE_HEIGHT = 100;
const BLOCK_GAP = 120;
const GRID_PITCH_X = 280;
const GRID_PITCH_Y = 180;

// ---------------------------------------------------------------------------
// Plan: everything ELK (or the grid) will see, derived once
// ---------------------------------------------------------------------------

interface Plan {
  mode: 'full' | 'mixed';
  /** Sub-canvas handed to ELK: the positionless nodes and their mutual edges. */
  canvas: Canvas;
  anchor: { x: number; y: number };
}

/** Whether `n` has a place on the canvas. A position with only a size (Auto Layout's input) has none. */
const isPositioned = (n: Node) => typeof n.position?.x === 'number' && typeof n.position?.y === 'number';

function buildPlan(input: PlacementInput): Plan | null {
  const nodes = input.canvas.nodes ?? [];
  const unpositioned = nodes.filter((n) => !isPositioned(n));
  if (unpositioned.length === 0) return null;

  if (unpositioned.length === nodes.length) {
    return { mode: 'full', canvas: input.canvas, anchor: { x: 0, y: 0 } };
  }

  const ids = new Set(unpositioned.map((n) => n.id));
  const edges = (input.canvas.edges ?? []).filter(
    (e) => ids.has(e.from.node) && ids.has(e.to.node),
  );
  return { mode: 'mixed', canvas: { nodes: unpositioned, edges }, anchor: anchorBelow(nodes) };
}

/** Top-left of the block: under the positioned nodes, aligned to their left edge. */
function anchorBelow(nodes: Node[]): { x: number; y: number } {
  let minX = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (!n.position || !isPositioned(n)) continue;
    minX = Math.min(minX, n.position.x);
    maxY = Math.max(maxY, n.position.y + (n.position.height ?? DEFAULT_NODE_HEIGHT));
  }
  return { x: minX, y: maxY + BLOCK_GAP };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Cache key of exactly what ELK will see; null when no node lacks a position. */
export function placementKey(input: PlacementInput): string | null {
  const plan = buildPlan(input);
  if (!plan) return null;
  const full = plan.mode === 'full';
  return JSON.stringify({
    mode: plan.mode,
    nodes: (plan.canvas.nodes ?? []).map((n) => [
      n.id,
      n.position?.width ?? DEFAULT_NODE_WIDTH,
      n.position?.height ?? DEFAULT_NODE_HEIGHT,
    ]),
    edges: (plan.canvas.edges ?? []).map((e) => [e.from.node, e.to.node]),
    ghostNodes: full ? (input.ghostNodes ?? []).map((g) => [g.id, g.width, g.height]) : [],
    ghostEdges: full ? (input.ghostEdges ?? []).map((g) => [g.source, g.target]) : [],
    anchor: full ? null : [plan.anchor.x, plan.anchor.y],
  });
}

/** Positions (integers, x/y only) for every node lacking `position`. Never touches canvas data. */
export async function placeUnpositioned(input: PlacementInput): Promise<Placed> {
  const plan = buildPlan(input);
  const placed: Placed = new Map();
  if (!plan) return placed;

  const full = plan.mode === 'full';
  const layout = await computeLayout(
    plan.canvas,
    full ? { ghostNodes: input.ghostNodes, ghostEdges: input.ghostEdges } : undefined,
  );

  const raw: Array<[string, { x: number; y: number }]> = [];
  for (const n of plan.canvas.nodes ?? []) {
    const p = layout.positions.get(n.id);
    if (p) raw.push([n.id, { x: p.x, y: p.y }]);
  }

  // Full mode keeps ELK's origin; mixed mode moves the block's top-left onto the anchor.
  const dx = full ? 0 : plan.anchor.x - Math.min(...raw.map(([, p]) => p.x));
  const dy = full ? 0 : plan.anchor.y - Math.min(...raw.map(([, p]) => p.y));
  for (const [id, p] of raw) {
    placed.set(id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
  }
  return placed;
}

/** Fallback when ELK is unavailable: ceil(sqrt(n)) columns, same anchor rules. */
export function gridPlacement(input: PlacementInput): Placed {
  const plan = buildPlan(input);
  const placed: Placed = new Map();
  if (!plan) return placed;

  const nodes = plan.canvas.nodes ?? [];
  const cols = Math.ceil(Math.sqrt(nodes.length));
  nodes.forEach((n, i) => {
    placed.set(n.id, {
      x: Math.round(plan.anchor.x + (i % cols) * GRID_PITCH_X),
      y: Math.round(plan.anchor.y + Math.floor(i / cols) * GRID_PITCH_Y),
    });
  });
  return placed;
}
