import { applyNodeChanges } from '@xyflow/react';
import type { Node as RFNode, Edge as RFEdge, NodeSelectionChange } from '@xyflow/react';
import { hasNodeType, listEntries, isAppend, type Canvas, type EdgeEndpoint, type InlineNode, type Node } from '@/types';
import { jobsOf, endReach, jobLabel } from '@/core/graph/jobs';
import { parseTypeRef } from '@/core/registry/version';
import { jobHandleId } from './jobHandles';
import type { CanvasNodeData, CanvasEdgeData, KeyArg, NodeBadges } from './types';
import { PROTOCOL_STYLES } from './types';
import type { CanvasDiff } from '@/core/diff/types';
import { edgeKey } from '@/core/diff/engine';
import { edgeRefKey } from '@/core/graph/engine';
import type { ArgDef, NodeDef } from '@/types/nodeDefSchema';
import { extractNamespace } from '@/core/namespaceColors';
import type { Box, FrameModel, Point, Size } from '@/core/frames/types';
import { EMPTY_FRAME, UNMEASURED_NODE, frameRects } from '@/core/frames/geometry';
import { resolvePushes } from '@/core/frames/push';
import { buildFrameModel, frameMemberIds } from '@/core/frames/model';
import { ROOT_CANVAS_KEY, MAIN_CANVAS_FILE, type LoadedCanvas } from '@/storage/fileResolver';

// ---------------------------------------------------------------------------
// Helpers for computing derived node data
// ---------------------------------------------------------------------------

const MAX_KEY_ARGS = 2;

/**
 * Extract the first N args whose current value differs from the ArgDef default.
 * Uses the arg ordering from `spec.args` as implicit priority.
 */
function computeKeyArgs(node: InlineNode, argDefs: ArgDef[] | undefined): KeyArg[] {
  if (!argDefs || argDefs.length === 0) return [];
  const nodeArgs = node.args;
  if (!nodeArgs) return [];

  const result: KeyArg[] = [];
  for (const def of argDefs) {
    if (result.length >= MAX_KEY_ARGS) break;
    const val = nodeArgs[def.name];
    if (val === undefined) continue;
    // Skip values that match the default
    if (def.default !== undefined && val === def.default) continue;
    result.push({ name: def.name, value: val });
  }
  return result;
}

/** Compute metadata badge flags from existing node data. */
function computeBadges(
  node: InlineNode | { id: string; ref: string },
  isRef: boolean,
  canvasesRef: Map<string, { data: Canvas }> | undefined,
): NodeBadges {
  const hasNotes = !isRef && 'notes' in node
    ? listEntries((node as InlineNode).notes).length > 0
    : false;
  const hasCodeRefs = !isRef && 'codeRefs' in node
    ? listEntries((node as InlineNode).codeRefs).length > 0
    : false;
  const childCount = isRef
    ? (canvasesRef?.get(node.id)?.data.nodes?.length ?? 0)
    : 0;
  return { hasNotes, hasCodeRefs, childCount };
}

/**
 * Build a namespace-grouped child summary for a RefNode container.
 * e.g. "3 compute · 2 data"
 */
function computeChildSummary(
  nodeId: string,
  canvasesRef: Map<string, { data: Canvas }> | undefined,
): string | undefined {
  const childCanvas = canvasesRef?.get(nodeId);
  const childNodes = childCanvas?.data.nodes;
  if (!childNodes || childNodes.length === 0) return undefined;

  const counts = new Map<string, number>();
  for (const child of childNodes) {
    let ns = 'other';
    if ('type' in child && child.type) {
      ns = extractNamespace(child.type) ?? 'other';
    } else {
      ns = 'subsystem';
    }
    counts.set(ns, (counts.get(ns) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .map(([ns, count]) => `${count} ${ns}`)
    .join(' · ');
}

// ---------------------------------------------------------------------------
// Main mapping
// ---------------------------------------------------------------------------

interface MapNodesOptions {
  canvas: Canvas | undefined;
  resolve: (type: string) => import('@/types/nodeDefSchema').NodeDef | undefined;
  canvasesRef: Map<string, { data: Canvas }> | undefined;
  /** Active canvas diff (undefined when diff overlay is off) */
  diff?: CanvasDiff;
  /**
   * Auto-placed positions for nodes without a `position`. When given, a node
   * with neither is omitted (it is still waiting), except a frame with members;
   * when absent, such a node falls back to (0,0).
   */
  placed?: ReadonlyMap<string, { x: number; y: number }>;
  /** Nodes the user cannot move (the base's own, in a combined canvas). */
  fixedNodeIds?: ReadonlySet<string>;
  /** The canvas's frames. Without it (an extending project before its base is ready) zones are drawn as nodes. */
  frames?: FrameModel;
}

export const FRAME_NODE_TYPE = 'archZoneFrame';

export function mapCanvasNodes(opts: MapNodesOptions): RFNode<CanvasNodeData>[] {
  const { canvas, resolve, canvasesRef, diff, placed, fixedNodeIds, frames } = opts;
  const rawNodes = canvas?.nodes ?? [];
  // A zone with members is never placed: its frame is drawn round them once they are.
  const framed = (id: string) => (frames?.frames.get(id)?.members.length ?? 0) > 0;
  const drawn = placed ? rawNodes.filter((n) => n.position || placed.has(n.id) || framed(n.id)) : rawNodes;
  return drawn.map((node) => {
    const isRef = 'ref' in node;
    const nodeType = isRef ? undefined : (node as { type?: string }).type;
    const nodeDef = nodeType === undefined ? undefined : resolve(nodeType);
    const nodeDiffStatus = diff?.nodes.get(node.id)?.status;

    // Compute derived data for visual density
    const keyArgs = !isRef && nodeDef
      ? computeKeyArgs(node as InlineNode, nodeDef.spec.args)
      : undefined;
    const badges = computeBadges(node, isRef, canvasesRef);
    const childSummary = isRef ? computeChildSummary(node.id, canvasesRef) : undefined;

    const data: CanvasNodeData = {
      node,
      nodeDef,
      isRef,
      diffStatus: nodeDiffStatus,
      keyArgs,
      badges,
      childSummary,
      ...jobDrawing(node, resolve),
    };
    const position = node.position ?? placed?.get(node.id) ?? { x: 0, y: 0 };
    const zone = frames?.frames.get(node.id);
    if (frames && zone) {
      // A base node never moves: not the zone itself (its membership is the base's, so a drop into
      // another frame could only be refused), nor anything its frame is drawn round.
      const locked =
        !!fixedNodeIds?.has(node.id) || frameMemberIds(frames, node.id).some((m) => fixedNodeIds?.has(m));
      // Hidden until `placeFrames` gives it a rectangle: its own position is not where it's drawn.
      return {
        id: node.id,
        type: FRAME_NODE_TYPE,
        position,
        // Below 0 even with the 1000 ReactFlow adds on selection; outer frames beneath inner ones.
        zIndex: -2000 + zone.depth,
        hidden: true,
        // Only the label: a press on the body reaches the canvas beneath, and one on the line its handles.
        dragHandle: '.zone-frame-label',
        ...(locked && { draggable: false }),
        // ReactFlow's wrapper sets `pointerEvents: 'all'` inline, then spreads `node.style`; only
        // this lets clicks, box selection and drops through the body to the canvas beneath.
        style: { pointerEvents: 'none' },
        data: {
          ...data,
          frame: {
            setsTrust: zone.setsTrust,
            trust: zone.setsTrust ? zone.trust : undefined,
            ...EMPTY_FRAME,
            ...(locked && { locked: true }),
          },
        },
      };
    }
    const rfNode: RFNode<CanvasNodeData> = { id: node.id, type: 'archNode', position, data };
    if (fixedNodeIds?.has(node.id)) rfNode.draggable = false;

    return rfNode;
  });
}

/** What a node's jobs add to its face: one job draws its ports as its own, several draw a group each. */
function jobDrawing(
  node: Node,
  resolve: (type: string) => NodeDef | undefined,
): Pick<CanvasNodeData, 'jobGroups' | 'jobPorts'> {
  const jobs = jobsOf(node);
  if (jobs.length === 0) return {};
  const portsOf = (type: string) => resolve(parseTypeRef(type).typeKey)?.spec.ports ?? [];
  if (jobs.length === 1) return { jobPorts: portsOf(jobs[0].type) };
  return {
    jobGroups: jobs.map((job) => {
      const ports = portsOf(job.type);
      return {
        name: job.name,
        label: jobLabel(job, { resolve }),
        inbound: ports.filter((p) => p.direction === 'inbound'),
        outbound: ports.filter((p) => p.direction === 'outbound'),
      };
    }),
  };
}

export interface FrameLayout {
  /** Rectangle of each frame that has one. */
  rects: Map<string, Box>;
  /** Where nodes are drawn pushed out of frames they aren't members of, and an empty frame's pushed origin. */
  pushed: Map<string, Point>;
}

/**
 * The last layout and the content it was computed from. The inputs are rebuilt on every call, so
 * equality is by content; the canvas is part of that content, so a different canvas misses and
 * replaces the entry. Callers only read a layout, never edit it.
 */
let lastLayout: { key: string; layout: FrameLayout } | undefined;

/**
 * Frame rectangles and screen pushes for `nodes` as `mapCanvasNodes` drew them. A member's box is
 * its drawn position plus its measured size (the node minimum until measured). Pushes come out of
 * this and are never read back in, so a push can't feed itself. Undefined while a canvas with
 * nodes has no recorded size yet: frames drawn from estimates alone would jump once measured.
 * `fixed`: nodes a push may not move (the base's own).
 */
export function layoutFrames(
  model: FrameModel,
  nodes: readonly RFNode<CanvasNodeData>[],
  sizes: ReadonlyMap<string, Size> | undefined,
  fixed?: ReadonlySet<string>,
): FrameLayout | undefined {
  const boxes = new Map<string, Box>();
  const origins = new Map<string, Point>();
  for (const n of nodes) {
    const zone = model.frames.get(n.id);
    if (zone) {
      // A zone's own position counts only while it lists no members: one with members is drawn round them.
      if (zone.members.length === 0) origins.set(n.id, n.position);
    } else {
      boxes.set(n.id, { ...n.position, ...(sizes?.get(n.id) ?? UNMEASURED_NODE) });
    }
  }
  if (!sizes && boxes.size > 0) return undefined;

  const key = layoutKey(model, boxes, origins, fixed);
  if (lastLayout?.key === key) return lastLayout.layout;

  const pushed = resolvePushes(model, boxes, origins, fixed);
  for (const [id, p] of pushed) {
    const b = boxes.get(id);
    if (b) boxes.set(id, { ...b, ...p });
    else if (origins.has(id)) origins.set(id, p);
  }
  const rects = frameRects(model, boxes, origins);
  for (const id of pushed.keys()) {
    if ((model.frames.get(id)?.members.length ?? 0) > 0) pushed.delete(id);
  }
  const layout = { rects, pushed };
  lastLayout = { key, layout };
  return layout;
}

/** Every input of `resolvePushes` and `frameRects`, as one string. */
function layoutKey(
  model: FrameModel,
  boxes: ReadonlyMap<string, Box>,
  origins: ReadonlyMap<string, Point>,
  fixed: ReadonlySet<string> | undefined,
): string {
  const parts: string[] = [];
  for (const id of model.order) {
    const f = model.frames.get(id);
    parts.push(`z${JSON.stringify([id, f?.parent, f?.depth, f?.members])}`);
  }
  for (const [id, hosts] of model.memberOf) parts.push(`m${JSON.stringify([id, hosts])}`);
  parts.push(`c${JSON.stringify([...model.conflicts].sort())}`);
  for (const [id, b] of boxes) parts.push(`b${id}\u0000${b.x},${b.y},${b.width},${b.height}`);
  for (const [id, o] of origins) parts.push(`o${id}\u0000${o.x},${o.y}`);
  parts.push(`f${JSON.stringify(fixed ? [...fixed].sort() : [])}`);
  return parts.join('\n');
}

/**
 * The node `placeFrames` last made from each node it was given. A re-layout that leaves a frame's
 * rectangle or a pushed node's spot as it was hands back that same object, so ReactFlow keeps its
 * own copy of it: a drag in progress, `measured` and the selection.
 */
const lastPlaced = new WeakMap<RFNode<CanvasNodeData>, RFNode<CanvasNodeData>>();

/** `nodes` with frames at their rectangles and pushed nodes at their spots; every other object kept. */
export function placeFrames(
  nodes: RFNode<CanvasNodeData>[],
  layout: FrameLayout | undefined,
): RFNode<CanvasNodeData>[] {
  if (!layout) return nodes;
  let changed = false;
  const out = nodes.map((n) => {
    const next = placed(n, layout);
    if (next !== n) changed = true;
    return next;
  });
  return changed ? out : nodes;
}

function placed(n: RFNode<CanvasNodeData>, layout: FrameLayout): RFNode<CanvasNodeData> {
  const last = lastPlaced.get(n);
  let next: RFNode<CanvasNodeData>;
  if (n.type === FRAME_NODE_TYPE) {
    const rect = layout.rects.get(n.id);
    if (!rect || !n.data.frame) return n;
    const { x, y, width, height } = rect;
    if (last && last.position.x === x && last.position.y === y && last.width === width && last.height === height) {
      return last;
    }
    next = {
      ...n,
      hidden: false,
      position: { x, y },
      width,
      height,
      data: { ...n.data, frame: { ...n.data.frame, width, height } },
    };
  } else {
    const spot = layout.pushed.get(n.id);
    if (!spot) return n;
    if (last && last.position.x === spot.x && last.position.y === spot.y) return last;
    next = { ...n, position: spot };
  }
  lastPlaced.set(n, next);
  return next;
}

/** A node drawn for the canvas's own content: not a frame, an inherited-edge end or a removed ghost. */
export function isMeasuredNode(n: RFNode<CanvasNodeData>): boolean {
  return n.type === 'archNode' && n.data.diffStatus !== 'removed';
}

/**
 * True when ReactFlow sizes `next` from the DOM the way it sized `mine`, its copy of the node before
 * it was mapped again: same renderer, drawn, and no size of its own (a frame has one).
 */
function sizedLike(mine: RFNode<CanvasNodeData>, next: RFNode<CanvasNodeData>): boolean {
  return next.type === mine.type && !next.hidden && next.width === undefined && next.height === undefined;
}

/**
 * `nextStore` as ReactFlow is to be given it. ReactFlow forgets what it knows of a node object it
 * hasn't seen: it hides the node until measured again, and drops its selection. So:
 * - a node whose store object is the same as in `prevStore` is ReactFlow's copy (`local`);
 * - a node mapped again (same id, a new object, as after every edit and registry replace) keeps
 *   ReactFlow's measured size, unless ReactFlow now sizes it another way (`sizedLike`). ReactFlow
 *   goes on observing it, so a size that really changed is still reported;
 * - and it stays selected if ReactFlow had it selected and `selectedIds`, the selection store's
 *   nodes, still holds it. The store moves on without ReactFlow (a paste selects the copies), and a
 *   selection the user no longer sees must not be kept for a drag to move.
 * Returns `local` itself when nothing changed.
 */
export function keepReactFlowState(
  prevStore: readonly RFNode<CanvasNodeData>[],
  nextStore: readonly RFNode<CanvasNodeData>[],
  local: RFNode<CanvasNodeData>[],
  selectedIds: ReadonlySet<string>,
): RFNode<CanvasNodeData>[] {
  const prevById = new Map(prevStore.map((n) => [n.id, n]));
  const localById = new Map(local.map((n) => [n.id, n]));
  const out = nextStore.map((n) => {
    const before = prevById.get(n.id);
    const mine = localById.get(n.id);
    if (!before || !mine) return n;
    if (before === n) return mine;
    const { width, height } = mine.measured ?? {};
    const measured = width !== undefined && height !== undefined && sizedLike(mine, n) ? { width, height } : undefined;
    const selected = !!mine.selected && selectedIds.has(n.id);
    return measured || selected ? { ...n, ...(measured && { measured }), ...(selected && { selected }) } : n;
  });
  return out.length === local.length && out.every((n, i) => n === local[i]) ? local : out;
}

/**
 * ReactFlow's own select changes that give `nodes` the store's selection: one for each node whose
 * flag differs, and none for a node ReactFlow doesn't let be selected (a ghost).
 */
export function selectionChanges(
  nodes: Iterable<Pick<RFNode, 'id' | 'selected' | 'selectable'>>,
  selectedIds: ReadonlySet<string>,
): NodeSelectionChange[] {
  const changes: NodeSelectionChange[] = [];
  for (const n of nodes) {
    const selected = selectedIds.has(n.id);
    if (n.selectable !== false && !!n.selected !== selected) changes.push({ type: 'select', id: n.id, selected });
  }
  return changes;
}

/**
 * `nodes` with the store's selection, applied as ReactFlow applies a click: only the nodes whose
 * flag changes become new objects, and each keeps its measured size, so ReactFlow hides none of them
 * to measure it again. Returns `nodes` itself when every flag already agrees.
 */
export function withSelection<N extends RFNode>(nodes: N[], selectedIds: ReadonlySet<string>): N[] {
  const changes = selectionChanges(nodes, selectedIds);
  return changes.length > 0 ? applyNodeChanges(changes, nodes) : nodes;
}

/** The names and types of a node's jobs: what decides which handles it draws. */
const jobsKey = (node: Node): string => jobsOf(node).map((j) => `${j.name}:${j.type}`).join('|');

/**
 * Ids of the nodes mapped again that keep their measured size (as `keepReactFlowState` gives it) and
 * may draw other handles than before. ReactFlow reads handle positions only when it measures a node,
 * and it measures one again by itself only when its size changes. A node's handles are its type's
 * ports, which change when the type resolves to another definition (a registry replace, a type
 * now known or unknown), and its jobs' ports, which change with their names or types.
 */
export function handlesToRemeasure(
  prevStore: readonly RFNode<CanvasNodeData>[],
  nextStore: readonly RFNode<CanvasNodeData>[],
): string[] {
  const prevById = new Map(prevStore.map((n) => [n.id, n]));
  return nextStore
    .filter((n) => {
      const before = prevById.get(n.id);
      return (
        !!before &&
        before !== n &&
        sizedLike(before, n) &&
        (before.data.nodeDef !== n.data.nodeDef || jobsKey(before.data.node) !== jobsKey(n.data.node))
      );
    })
    .map((n) => n.id);
}

interface MapEdgesOptions {
  canvas: Canvas | undefined;
  selectedEdgeKeys: ReadonlySet<string>;
  /** Active canvas diff (undefined when diff overlay is off) */
  diff?: CanvasDiff;
  /** Nodes not drawn (still waiting for placement); edges touching them are omitted. */
  hiddenNodeIds?: ReadonlySet<string>;
  /** Resolves a node type, so an edge can start and end at the port handles its nodes draw. */
  resolve?: (type: string) => import('@/types/nodeDefSchema').NodeDef | undefined;
}

export function mapCanvasEdges(opts: MapEdgesOptions): RFEdge<CanvasEdgeData>[] {
  const { canvas, selectedEdgeKeys, diff, hiddenNodeIds, resolve } = opts;
  const rawEdges = (canvas?.edges ?? []).filter(
    (e) => !hiddenNodeIds || (!hiddenNodeIds.has(e.from.node) && !hiddenNodeIds.has(e.to.node)),
  );
  const nodes = new Map((canvas?.nodes ?? []).map((n) => [n.id, n] as const));
  const declared = (type: string, port: string, direction: 'inbound' | 'outbound') =>
    resolve?.(type)?.spec.ports?.find((p) => p.name === port && p.direction === direction);
  // ReactFlow drops an edge whose handle the node doesn't draw, and a node draws one per declared port.
  const handle = (end: EdgeEndpoint, side: 'source' | 'target') => {
    const direction = side === 'source' ? 'outbound' : 'inbound';
    const node = nodes.get(end.node);
    const own = () => {
      const type = end.port === undefined || !node || !hasNodeType(node) ? undefined : node.type;
      return type !== undefined && end.port !== undefined && declared(type, end.port, direction) ? end.port : undefined;
    };
    if (!node || !hasNodeType(node) || !resolve) return own();
    const reach = endReach(node, end, { resolve });
    const jobs = jobsOf(node);
    if (jobs.length === 1 && end.job === undefined && end.port !== undefined) {
      // The type's own port of this direction wins; else the one job's.
      const job = jobs[0];
      return own() ?? (declared(parseTypeRef(job.type).typeKey, end.port, direction) ? end.port : undefined);
    }
    if (reach?.kind !== 'job') return own();
    if (jobs.length < 2) {
      return end.port !== undefined && declared(reach.type, end.port, direction) ? end.port : own();
    }
    // A group draws a handle per declared port, or one default for a direction with none.
    const ports = resolve(reach.type)?.spec.ports?.filter((p) => p.direction === direction) ?? [];
    const port = end.port !== undefined && ports.some((p) => p.name === end.port) ? end.port : ports[0]?.name;
    return jobHandleId(reach.job.name, side, port);
  };
  return rawEdges.map((edge) => {
    const protocol = edge.protocol;
    const styleCategory: 'sync' | 'async' | 'default' =
      protocol !== undefined
        ? (PROTOCOL_STYLES[protocol] ?? 'default')
        : 'default';
    const selectionKey = edgeRefKey(edge);
    const isSelected = selectedEdgeKeys.has(selectionKey);
    // Compute diff status for this edge
    const diffEdgeKey = edgeKey(edge);
    const edgeDiffStatus = diff?.edges.get(diffEdgeKey)?.status;
    const data: CanvasEdgeData = { edge, styleCategory, isSelected, diffStatus: edgeDiffStatus };
    return {
      id: selectionKey,
      source: edge.from.node,
      target: edge.to.node,
      sourceHandle: handle(edge.from, 'source'),
      targetHandle: handle(edge.to, 'target'),
      type: 'archEdge',
      data,
    };
  });
}

// ---------------------------------------------------------------------------
// Ghost nodes/edges for removed items (visible when diff overlay is active)
// ---------------------------------------------------------------------------

interface MapRemovedNodesOptions {
  diff: CanvasDiff | undefined;
  baseCanvas: Canvas | undefined;
  resolve: (type: string) => import('@/types/nodeDefSchema').NodeDef | undefined;
  /** Where a ghost of a node with no saved position is drawn: where the base places it. */
  placed?: ReadonlyMap<string, { x: number; y: number }>;
  /** The live canvas draws zones as frames, so a removed zone is drawn as a ghost frame too. */
  drawFrames?: boolean;
  /** This canvas's measured node sizes (the node minimum for a node not in it). */
  sizes?: ReadonlyMap<string, Size>;
}

/**
 * Frame model and rectangles of the base canvas alone: a ghost needs only its members, its nesting
 * on this canvas and whether it sets trust. Undefined when the base writes `contains` as `{ append }`,
 * as the overlay functions only take plain lists.
 */
function ghostFrames(
  baseCanvas: Canvas,
  placed: ReadonlyMap<string, Point> | undefined,
  sizes: ReadonlyMap<string, Size> | undefined,
): { model: FrameModel; rects: Map<string, Box> } | undefined {
  const nodes = baseCanvas.nodes ?? [];
  if (nodes.some((n) => 'contains' in n && isAppend(n.contains))) return undefined;
  const root: LoadedCanvas = { filePath: MAIN_CANVAS_FILE, data: baseCanvas };
  const model = buildFrameModel(
    { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[MAIN_CANVAS_FILE, root]]), errors: [] },
    ROOT_CANVAS_KEY,
  );
  const boxes = new Map<string, Box>();
  const origins = new Map<string, Point>();
  for (const n of nodes) {
    const p = n.position ?? placed?.get(n.id);
    if (model.frames.has(n.id)) origins.set(n.id, p ?? { x: 0, y: 0 });
    else if (p) boxes.set(n.id, { ...p, ...(sizes?.get(n.id) ?? UNMEASURED_NODE) });
  }
  return { model, rects: frameRects(model, boxes, origins) };
}

/**
 * Create read-only ghost RFNodes for nodes that exist in the base canvas but
 * were removed in the current canvas. These appear with `diffStatus: 'removed'`
 * so the NodeRenderer renders them with the `diff-removed` style (faded out,
 * dashed border, etc.).
 */
export function mapRemovedNodes(opts: MapRemovedNodesOptions): RFNode<CanvasNodeData>[] {
  const { diff, baseCanvas, resolve, placed, drawFrames, sizes } = opts;
  if (!diff || !baseCanvas) return [];
  const framed = drawFrames ? ghostFrames(baseCanvas, placed, sizes) : undefined;

  const baseNodeMap = new Map(
    (baseCanvas.nodes ?? []).map((n) => [n.id, n]),
  );

  const ghosts: RFNode<CanvasNodeData>[] = [];

  for (const [nodeId, nodeDiff] of diff.nodes) {
    if (nodeDiff.status !== 'removed') continue;
    const baseNode = baseNodeMap.get(nodeId);
    if (!baseNode) continue;

    const isRef = 'ref' in baseNode;
    const nodeDef = hasNodeType(baseNode) ? resolve(baseNode.type) : undefined;

    const zone = framed?.model.frames.get(nodeId);
    const rect = framed?.rects.get(nodeId);
    if (zone && rect) {
      // Beneath every live frame; `style` overrides the pointer-events ReactFlow sets on the wrapper.
      ghosts.push({
        id: nodeId,
        type: FRAME_NODE_TYPE,
        position: { x: rect.x, y: rect.y },
        width: rect.width,
        height: rect.height,
        zIndex: -3000 + zone.depth,
        selectable: false,
        draggable: false,
        connectable: false,
        style: { pointerEvents: 'none' },
        data: {
          node: baseNode,
          nodeDef,
          isRef: false,
          diffStatus: 'removed',
          frame: {
            setsTrust: zone.setsTrust,
            trust: zone.setsTrust ? zone.trust : undefined,
            width: rect.width,
            height: rect.height,
            ghost: true,
          },
        },
      });
      continue;
    }

    ghosts.push({
      id: nodeId,
      type: 'archNode',
      position: baseNode.position ?? placed?.get(nodeId) ?? { x: 0, y: 0 },
      data: {
        node: baseNode,
        nodeDef,
        isRef,
        diffStatus: 'removed',
      },
      // Beneath live nodes: a ghost is opaque, and one without a saved position lands at {0,0},
      // where it would otherwise cover a live node.
      zIndex: -1,
      selectable: false,
      draggable: false,
      connectable: false,
    });
  }

  return ghosts;
}

interface MapRemovedEdgesOptions {
  diff: CanvasDiff | undefined;
  baseCanvas: Canvas | undefined;
}

/**
 * Create read-only ghost RFEdges for edges that exist in the base canvas but
 * were removed in the current canvas. These appear with `diffStatus: 'removed'`
 * so the EdgeRenderer renders them with the `edge-diff-removed` style (dashed,
 * faded).
 */
export function mapRemovedEdges(opts: MapRemovedEdgesOptions): RFEdge<CanvasEdgeData>[] {
  const { diff, baseCanvas } = opts;
  if (!diff || !baseCanvas) return [];

  // Build a lookup from edge key → base Edge object
  const baseEdgeMap = new Map(
    (baseCanvas.edges ?? []).map((e) => [edgeKey(e), e]),
  );

  const ghosts: RFEdge<CanvasEdgeData>[] = [];

  for (const [key, edgeDiff] of diff.edges) {
    if (edgeDiff.status !== 'removed') continue;
    const baseEdge = baseEdgeMap.get(key);
    if (!baseEdge) continue;

    const protocol = baseEdge.protocol;
    const styleCategory: 'sync' | 'async' | 'default' =
      protocol !== undefined
        ? (PROTOCOL_STYLES[protocol] ?? 'default')
        : 'default';

    ghosts.push({
      id: `diff-removed-${edgeRefKey(baseEdge)}`,
      source: baseEdge.from.node,
      target: baseEdge.to.node,
      type: 'archEdge',
      selectable: false,
      data: {
        edge: baseEdge,
        styleCategory,
        diffStatus: 'removed',
      },
    });
  }

  return ghosts;
}
