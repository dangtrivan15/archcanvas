import type { Canvas, Node } from '@/types';
import type { Box, Point, Size } from '@/core/frames/types';
import { EMPTY_FRAME } from '@/core/frames/geometry';
import {
  computeLayout,
  groupTree,
  type GhostLayoutEdge,
  type GhostLayoutNode,
  type LayoutGroup,
} from './elk';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PlacementInput {
  /** Edges must already be layout-ready (cross-scope endpoints collapsed). */
  canvas: Canvas;
  ghostNodes?: GhostLayoutNode[];
  ghostEdges?: GhostLayoutEdge[];
  /** The canvas's zones. A zone with anything laid out in it is drawn round its members, so it is never placed. */
  groups?: LayoutGroup[];
  /**
   * Every zone the canvas draws round members. A zone whose only members are laid out in another
   * zone (a node two zones list goes in the first) holds nothing in `groups`, yet is drawn round
   * them, so it is never placed nor laid out either.
   */
  framed?: string[];
}

type Placed = Map<string, Point>;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_NODE_WIDTH = 200;
const DEFAULT_NODE_HEIGHT = 100;
const BLOCK_GAP = 120;
const GRID_PITCH_X = 280;
const GRID_PITCH_Y = 180;
/** ELK's node spacing; also the clearance a block beside a zone keeps from positioned nodes. */
const BESIDE_GAP = 80;

// ---------------------------------------------------------------------------
// Plan: everything ELK (or the grid) will see, derived once
// ---------------------------------------------------------------------------

/** Positionless members of one zone, laid out as a small grid next to the zone's positioned members. */
interface BesideBlock {
  zone: string;
  at: Point;
  /** `[id, dx, dy]` from `at`, in canvas order. */
  cells: [string, number, number][];
}

interface Plan {
  mode: 'full' | 'mixed';
  /** What ELK sees. Mixed mode: the block's nodes, the zones laid out round them, and the edges among them. */
  canvas: Canvas;
  /** The block's nodes that get a spot from ELK (or the grid). */
  place: Node[];
  /** The zones ELK lays out round the block's nodes. */
  groups: LayoutGroup[];
  /** Top-left of the block in mixed mode. */
  anchor: Point;
  beside: BesideBlock[];
  sizeOf: (n: Node) => Size;
}

/** Whether `n` has a place on the canvas. A position with only a size (Auto Layout's input) has none. */
const isPositioned = (n: Node) => typeof n.position?.x === 'number' && typeof n.position?.y === 'number';

/** The zones among `nodeIds` with anything laid out in them: their frames come from their members. */
export function framedGroupIds(groups: readonly LayoutGroup[], nodeIds: ReadonlySet<string>): Set<string> {
  return new Set(groupTree(groups, nodeIds).values());
}

const union = (a: Box | undefined, b: Box): Box => {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

/** Closer than `BESIDE_GAP` on both axes. */
const near = (r: Box, o: Box) =>
  r.x < o.x + o.width + BESIDE_GAP && o.x < r.x + r.width + BESIDE_GAP
  && r.y < o.y + o.height + BESIDE_GAP && o.y < r.y + r.height + BESIDE_GAP;

/** Right of `anchor`, else below it, else right of it and past everything in the way. */
function spotBeside(anchor: Box, size: Size, obstacles: readonly Box[]): Point {
  const hits = (p: Point) => obstacles.filter((o) => near({ ...p, ...size }, o));
  const right = { x: anchor.x + anchor.width + BESIDE_GAP, y: anchor.y };
  if (hits(right).length === 0) return right;
  const below = { x: anchor.x, y: anchor.y + anchor.height + BESIDE_GAP };
  if (hits(below).length === 0) return below;
  let at = right;
  for (let hit = hits(at); hit.length > 0; hit = hits(at)) {
    at = { x: Math.max(...hit.map((o) => o.x + o.width)) + BESIDE_GAP, y: at.y };
  }
  return at;
}

/** `canvas` without the nodes in `drop` and their edges; `canvas` itself when there are none. */
function without(canvas: Canvas, drop: ReadonlySet<string>): Canvas {
  if (drop.size === 0) return canvas;
  return {
    ...canvas,
    nodes: (canvas.nodes ?? []).filter((n) => !drop.has(n.id)),
    edges: (canvas.edges ?? []).filter((e) => !drop.has(e.from.node) && !drop.has(e.to.node)),
  };
}

function buildPlan(input: PlacementInput): Plan | null {
  const nodes = input.canvas.nodes ?? [];
  const ids = new Set(nodes.map((n) => n.id));
  const up = groupTree(input.groups ?? [], ids);
  const holding = new Set(up.values());
  // Zones drawn round members that are all laid out in other zones: never placed, and ELK never sees them.
  const elsewhere = new Set((input.framed ?? []).filter((id) => ids.has(id) && !holding.has(id)));
  const canvas = without(input.canvas, elsewhere);
  const groups = elsewhere.size > 0 ? (input.groups ?? []).filter((g) => !elsewhere.has(g.id)) : (input.groups ?? []);
  const framed = new Set([...holding, ...elsewhere]);
  const groupIds = new Set(groups.map((g) => g.id));
  const sizeOf = (n: Node): Size => {
    const empty = groupIds.has(n.id) && !framed.has(n.id);
    return {
      width: n.position?.width ?? (empty ? EMPTY_FRAME.width : DEFAULT_NODE_WIDTH),
      height: n.position?.height ?? (empty ? EMPTY_FRAME.height : DEFAULT_NODE_HEIGHT),
    };
  };

  const need = nodes.filter((n) => !isPositioned(n) && !framed.has(n.id));
  if (need.length === 0) return null;

  // A framed zone's own position is ignored (its frame is drawn round its members).
  if (nodes.every((n) => framed.has(n.id) || !isPositioned(n))) {
    return { mode: 'full', canvas, place: need, groups, anchor: { x: 0, y: 0 }, beside: [], sizeOf };
  }

  const positioned = nodes.filter((n) => isPositioned(n) && !framed.has(n.id));
  const boxOf = (n: Node): Box => ({ x: n.position!.x, y: n.position!.y, ...sizeOf(n) });

  // Each zone's positioned contents at any depth, as one box: where its frame already is.
  const anchors = new Map<string, Box>();
  for (const n of positioned) {
    const box = boxOf(n);
    for (let g = up.get(n.id); g !== undefined; g = up.get(g)) anchors.set(g, union(anchors.get(g), box));
  }
  const targetOf = (id: string) => {
    for (let g = up.get(id); g !== undefined; g = up.get(g)) if (anchors.has(g)) return g;
    return undefined;
  };

  const besideOf = new Map<string, Node[]>();
  const place: Node[] = [];
  for (const n of need) {
    const zone = targetOf(n.id);
    if (zone === undefined) place.push(n);
    else if (besideOf.has(zone)) besideOf.get(zone)!.push(n);
    else besideOf.set(zone, [n]);
  }

  const fixed = positioned.map(boxOf);
  const blocks: Box[] = [];
  const beside: BesideBlock[] = [];
  for (const [zone, members] of besideOf) {
    const cols = Math.ceil(Math.sqrt(members.length));
    const cells = members.map((n, i): [string, number, number] => [
      n.id,
      (i % cols) * GRID_PITCH_X,
      Math.floor(i / cols) * GRID_PITCH_Y,
    ]);
    let width = 0;
    let height = 0;
    members.forEach((n, i) => {
      const s = sizeOf(n);
      width = Math.max(width, cells[i][1] + s.width);
      height = Math.max(height, cells[i][2] + s.height);
    });
    const at = spotBeside(anchors.get(zone)!, { width, height }, [...fixed, ...blocks]);
    beside.push({ zone, at, cells });
    blocks.push({ ...at, width, height });
  }

  // The block's zones: none of them or above them has positioned contents. An empty zone in the
  // block is one too, so ELK keeps its frame's size and puts it inside its parent.
  const placeIds = new Set(place.map((n) => n.id));
  const unanchored = (id: string) => {
    for (let g: string | undefined = id; g !== undefined; g = up.get(g)) if (anchors.has(g)) return false;
    return true;
  };
  const blockGroups = groups.filter((g) => (framed.has(g.id) ? unanchored(g.id) : placeIds.has(g.id)));
  const zoneIds = new Set(blockGroups.map((g) => g.id));
  const blockNodes = nodes.filter((n) => placeIds.has(n.id) || zoneIds.has(n.id));
  const blockIds = new Set(blockNodes.map((n) => n.id));
  const edges = (canvas.edges ?? []).filter((e) => blockIds.has(e.from.node) && blockIds.has(e.to.node));

  // Top-left of the block: under everything positioned or placed beside a zone, aligned to the left edge.
  let minX = Infinity;
  let maxY = -Infinity;
  for (const n of positioned) {
    minX = Math.min(minX, n.position!.x);
    maxY = Math.max(maxY, n.position!.y + sizeOf(n).height);
  }
  for (const b of blocks) maxY = Math.max(maxY, b.y + b.height);

  return {
    mode: 'mixed',
    canvas: { nodes: blockNodes, edges },
    place,
    groups: blockGroups,
    anchor: { x: minX, y: maxY + BLOCK_GAP },
    beside,
    sizeOf,
  };
}

function placeBeside(plan: Plan, placed: Placed): void {
  for (const { at, cells } of plan.beside) {
    for (const [id, dx, dy] of cells) placed.set(id, { x: Math.round(at.x + dx), y: Math.round(at.y + dy) });
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Cache key of exactly what ELK will see and where the beside blocks go; null when no node needs a spot. */
export function placementKey(input: PlacementInput): string | null {
  const plan = buildPlan(input);
  if (!plan) return null;
  const full = plan.mode === 'full';
  return JSON.stringify({
    mode: plan.mode,
    nodes: (plan.canvas.nodes ?? []).map((n) => {
      const { width, height } = plan.sizeOf(n);
      return [n.id, width, height];
    }),
    edges: (plan.canvas.edges ?? []).map((e) => [e.from.node, e.to.node]),
    ghostNodes: full ? (input.ghostNodes ?? []).map((g) => [g.id, g.width, g.height]) : [],
    ghostEdges: full ? (input.ghostEdges ?? []).map((g) => [g.source, g.target]) : [],
    anchor: full ? null : [plan.anchor.x, plan.anchor.y],
    // Only with zones, so a canvas without them keeps its key.
    ...(plan.groups.length > 0 && { groups: plan.groups.map((g) => [g.id, g.members, g.parent ?? null]) }),
    ...(plan.beside.length > 0 && { beside: plan.beside.map((b) => [b.zone, b.at.x, b.at.y, b.cells]) }),
  });
}

/** Positions (integers, x/y only) for every node lacking `position`, except framed zones. Never touches canvas data. */
export async function placeUnpositioned(input: PlacementInput): Promise<Placed> {
  const plan = buildPlan(input);
  const placed: Placed = new Map();
  if (!plan) return placed;
  placeBeside(plan, placed);
  if (plan.place.length === 0) return placed;

  const full = plan.mode === 'full';
  const groups = plan.groups.length > 0 ? { groups: plan.groups } : undefined;
  const layout = await computeLayout(
    plan.canvas,
    full ? { ghostNodes: input.ghostNodes, ghostEdges: input.ghostEdges, ...groups } : groups,
  );

  // A framed zone gets no position from ELK: only the block's nodes do.
  const raw: Array<[string, Point]> = [];
  for (const n of plan.place) {
    const p = layout.positions.get(n.id);
    if (p) raw.push([n.id, { x: p.x, y: p.y }]);
  }
  if (raw.length === 0) return placed;

  // Full mode keeps ELK's origin; mixed mode moves the block's top-left onto the anchor.
  const dx = full ? 0 : plan.anchor.x - Math.min(...raw.map(([, p]) => p.x));
  const dy = full ? 0 : plan.anchor.y - Math.min(...raw.map(([, p]) => p.y));
  for (const [id, p] of raw) {
    placed.set(id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) });
  }
  return placed;
}

/** Fallback when ELK is unavailable: the beside blocks, then ceil(sqrt(n)) columns at the same anchor. */
export function gridPlacement(input: PlacementInput): Placed {
  const plan = buildPlan(input);
  const placed: Placed = new Map();
  if (!plan) return placed;
  placeBeside(plan, placed);

  const cols = Math.ceil(Math.sqrt(plan.place.length));
  plan.place.forEach((n, i) => {
    placed.set(n.id, {
      x: Math.round(plan.anchor.x + (i % cols) * GRID_PITCH_X),
      y: Math.round(plan.anchor.y + Math.floor(i / cols) * GRID_PITCH_Y),
    });
  });
  return placed;
}
