import type { Node as RFNode, Edge as RFEdge } from '@xyflow/react';
import { hasNodeType, listEntries, type Canvas, type InlineNode } from '@/types';
import type { CanvasNodeData, CanvasEdgeData, KeyArg, NodeBadges } from './types';
import { PROTOCOL_STYLES } from './types';
import type { CanvasDiff } from '@/core/diff/types';
import { edgeKey } from '@/core/diff/engine';
import { edgeRefKey } from '@/core/graph/engine';
import type { ArgDef } from '@/types/nodeDefSchema';
import { extractNamespace } from '@/core/namespaceColors';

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
   * with neither is omitted (it is still waiting); when absent, such a node
   * falls back to (0,0).
   */
  placed?: ReadonlyMap<string, { x: number; y: number }>;
  /** Nodes the user cannot move (the base's own, in a combined canvas). */
  fixedNodeIds?: ReadonlySet<string>;
}

export function mapCanvasNodes(opts: MapNodesOptions): RFNode<CanvasNodeData>[] {
  const { canvas, resolve, canvasesRef, diff, placed, fixedNodeIds } = opts;
  const rawNodes = canvas?.nodes ?? [];
  const drawn = placed ? rawNodes.filter((n) => n.position || placed.has(n.id)) : rawNodes;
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
    };
    const rfNode: RFNode<CanvasNodeData> = {
      id: node.id,
      type: 'archNode',
      position: node.position ?? placed?.get(node.id) ?? { x: 0, y: 0 },
      data,
    };
    if (fixedNodeIds?.has(node.id)) rfNode.draggable = false;

    return rfNode;
  });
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
  const types = new Map((canvas?.nodes ?? []).flatMap((n) => (hasNodeType(n) ? [[n.id, n.type] as const] : [])));
  // ReactFlow drops an edge whose handle the node doesn't draw, and a node draws one per declared port.
  const handle = (nodeId: string, port: string | undefined, direction: 'inbound' | 'outbound') => {
    const type = port === undefined ? undefined : types.get(nodeId);
    const ports = type === undefined ? undefined : resolve?.(type)?.spec.ports;
    return ports?.some((p) => p.name === port && p.direction === direction) ? port : undefined;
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
    const diffEdgeKey = `${edge.from.node}:${edge.from.port ?? ''}→${edge.to.node}:${edge.to.port ?? ''}`;
    const edgeDiffStatus = diff?.edges.get(diffEdgeKey)?.status;
    const data: CanvasEdgeData = { edge, styleCategory, isSelected, diffStatus: edgeDiffStatus };
    return {
      id: selectionKey,
      source: edge.from.node,
      target: edge.to.node,
      sourceHandle: handle(edge.from.node, edge.from.port, 'outbound'),
      targetHandle: handle(edge.to.node, edge.to.port, 'inbound'),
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
}

/**
 * Create read-only ghost RFNodes for nodes that exist in the base canvas but
 * were removed in the current canvas. These appear with `diffStatus: 'removed'`
 * so the NodeRenderer renders them with the `diff-removed` style (faded out,
 * dashed border, etc.).
 */
export function mapRemovedNodes(opts: MapRemovedNodesOptions): RFNode<CanvasNodeData>[] {
  const { diff, baseCanvas, resolve, placed } = opts;
  if (!diff || !baseCanvas) return [];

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
