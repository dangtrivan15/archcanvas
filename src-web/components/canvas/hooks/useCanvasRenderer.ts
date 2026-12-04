import { useEffect, useMemo } from 'react';
import type { Node as RFNode, Edge as RFEdge } from '@xyflow/react';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useDiffStore } from '@/store/diffStore';
import { useBaseStore } from '@/store/baseStore';
import { useCombined, viewsOf } from '@/store/combinedCanvas';
import { usePlacementStore } from '@/store/placementStore';
import { edgeKey } from '@/core/diff/engine';
import { placementKey } from '@/core/layout/placement';
import { type CanvasNodeData, type CanvasEdgeData, PROTOCOL_STYLES } from '../types';
import { extractInheritedEdges } from '../inheritedEdges';
import { buildLayoutInput, GHOST_NODE_PREFIX } from '../layoutInput';
import { mapCanvasNodes, mapCanvasEdges, mapRemovedNodes, mapRemovedEdges } from '../mapCanvasData';

export { GHOST_NODE_PREFIX };

type Placed = ReadonlyMap<string, { x: number; y: number }>;
const NO_POSITIONS: Placed = new Map();

export function useCanvasRenderer(): {
  nodes: RFNode<CanvasNodeData>[];
  edges: RFEdge<CanvasEdgeData>[];
  /** Positionless nodes exist and their placement has not finished for the current canvas data. */
  placementPending: boolean;
  /** Drawn nodes whose position came from auto-placement. */
  autoPlacedCount: number;
} {
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const canvas = useFileStore((s) => s.getCanvas(canvasId));
  const resolve = useRegistryStore((s) => s.resolve);
  // NOTE: selectedNodeIds is intentionally NOT subscribed here. Each
  // NodeRenderer subscribes to its own selection state directly from
  // canvasStore. This keeps the rfNodes array stable across selection
  // changes — otherwise the entire array gets fresh object references on
  // every click, ReactFlow loses internal `measured` state during the
  // re-sync, and a fast click→drag races into ReactFlow error #015 (the
  // disappearing-node bug, particularly on WebKit/Tauri).
  const selectedEdgeKeys = useCanvasStore((s) => s.selectedEdgeKeys);
  const breadcrumb = useNavigationStore((s) => s.breadcrumb);
  const parentEdges = useNavigationStore((s) => s.parentEdges);

  // Subscribe to canvases Map reference for reactivity — the Map is cloned on
  // every canvas mutation, so this re-runs auto-fit sizing when child content changes.
  const ownCanvasesRef = useFileStore((s) => s.project?.canvases);
  // A project that extends another shows the combined canvas; every other project shows its own file.
  const combined = useCombined(canvasId);
  const baseVersion = useBaseStore((s) => s.version);
  const baseOfCanvas = useBaseStore((s) => s.canvases.get(canvasId));
  const canvasesRef = useMemo(
    () => (combined ? viewsOf(ownCanvasesRef) : ownCanvasesRef),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ownCanvasesRef, combined !== undefined, baseVersion],
  );
  const view = combined?.canvas ?? canvas?.data;

  // Diff overlay state — only subscribe to canvas diff when enabled
  const canvasDiff = useDiffStore((s) => s.enabled ? s.canvasDiffs.get(canvasId) : undefined);
  const baseCanvas = useDiffStore((s) => s.enabled ? s.baseCanvases.get(canvasId) : undefined);
  const showRemoved = useDiffStore((s) => s.filter.showRemoved);
  const diffEnabled = useDiffStore((s) => s.enabled);

  // What marks nodes and edges: the git overlay while it is on, else this project's changes to its base.
  const marks = diffEnabled ? canvasDiff : combined?.diff;

  // Placement of nodes that have no `position`. The same layout input as Auto
  // Layout; the store runs it asynchronously and keeps the newest result.
  const layoutInput = useMemo(
    () => (view ? buildLayoutInput(view, canvasId, breadcrumb, parentEdges) : null),
    [view, canvasId, breadcrumb, parentEdges],
  );
  const key = useMemo(() => (layoutInput ? placementKey(layoutInput) : null), [layoutInput]);
  const result = usePlacementStore((s) => s.results.get(canvasId));

  useEffect(() => {
    if (layoutInput) usePlacementStore.getState().ensure(canvasId, layoutInput);
  }, [canvasId, layoutInput]);

  // A fully positioned canvas has no `placed` map: nothing is hidden, nothing is async.
  // While a newer placement runs, the previous result keeps the nodes it knows on screen.
  const placed: Placed | undefined = key === null ? undefined : (result?.positions ?? NO_POSITIONS);
  const placementPending = key !== null && result?.key !== key;
  // First entry to this canvas, nothing placed yet: draw none of it, so the view
  // that frames the canvas on entry sees every node and edge at once.
  const awaitingFirstPlacement = placementPending && result === undefined;

  const { hiddenNodeIds, autoPlaced } = useMemo(() => {
    if (!placed) return { hiddenNodeIds: undefined, autoPlaced: NO_POSITIONS };
    const hidden = new Set<string>();
    const drawn = new Map<string, { x: number; y: number }>();
    for (const n of view?.nodes ?? []) {
      if (n.position) continue;
      const p = placed.get(n.id);
      if (p) drawn.set(n.id, p);
      else hidden.add(n.id);
    }
    return { hiddenNodeIds: hidden, autoPlaced: drawn as Placed };
  }, [view, placed]);

  // Publish what is drawn so a position write can pin it. Not subscribed to: this hook writes it.
  useEffect(() => {
    if (key !== null) usePlacementStore.getState().setDisplayed(canvasId, autoPlaced);
  }, [canvasId, key, autoPlaced]);

  const nodes = useMemo<RFNode<CanvasNodeData>[]>(
    () => mapCanvasNodes({
      canvas: awaitingFirstPlacement ? undefined : view,
      resolve,
      canvasesRef,
      diff: marks,
      placed,
    }),
    [view, resolve, canvasesRef, marks, placed, awaitingFirstPlacement],
  );

  const edges = useMemo<RFEdge<CanvasEdgeData>[]>(
    () => mapCanvasEdges({
      canvas: awaitingFirstPlacement ? undefined : view,
      selectedEdgeKeys,
      diff: marks,
      hiddenNodeIds,
    }),
    [view, selectedEdgeKeys, marks, hiddenNodeIds, awaitingFirstPlacement],
  );

  // Ghost nodes/edges for removed items (from the base canvas, not in current)
  const { removedNodes, removedEdges } = useMemo(() => {
    const none = { removedNodes: [] as RFNode<CanvasNodeData>[], removedEdges: [] as RFEdge<CanvasEdgeData>[] };
    let ghosts = none;
    if (diffEnabled) {
      if (showRemoved) {
        ghosts = {
          removedNodes: mapRemovedNodes({ diff: canvasDiff, baseCanvas, resolve }),
          removedEdges: mapRemovedEdges({ diff: canvasDiff, baseCanvas }),
        };
      }
    } else if (combined) {
      ghosts = {
        removedNodes: mapRemovedNodes({ diff: combined.diff, baseCanvas: baseOfCanvas, resolve }),
        removedEdges: mapRemovedEdges({ diff: combined.diff, baseCanvas: baseOfCanvas }),
      };
    }
    if (!combined) return ghosts;
    // The nodes are the combined canvas's, so a ghost is drawn only for an id or edge it does not hold
    // (the overlay's diff compares this project's own files, which can name a base item still on screen).
    const present = new Set((combined.canvas.nodes ?? []).map((n) => n.id));
    const presentEdges = new Set((combined.canvas.edges ?? []).map(edgeKey));
    return {
      removedNodes: ghosts.removedNodes.filter((n) => !present.has(n.id)),
      removedEdges: ghosts.removedEdges.filter((e) => !e.data || !presentEdges.has(edgeKey(e.data.edge))),
    };
  }, [diffEnabled, showRemoved, canvasDiff, baseCanvas, resolve, combined, baseOfCanvas]);

  // Inherited edges from parent scope (only when inside a child canvas)
  const { inheritedRFEdges, ghostNodes } = useMemo(() => {
    if (awaitingFirstPlacement || breadcrumb.length <= 1 || parentEdges.length === 0) {
      return { inheritedRFEdges: [] as RFEdge<CanvasEdgeData>[], ghostNodes: [] as RFNode<CanvasNodeData>[] };
    }

    const inherited = extractInheritedEdges(parentEdges, canvasId);
    if (inherited.length === 0) {
      return { inheritedRFEdges: [] as RFEdge<CanvasEdgeData>[], ghostNodes: [] as RFNode<CanvasNodeData>[] };
    }

    const ghostNodeMap = new Map<string, RFNode<CanvasNodeData>>();
    const rfEdges: RFEdge<CanvasEdgeData>[] = [];

    for (const ie of inherited) {
      // Its local end is not drawn yet; ReactFlow has no node to attach the edge to.
      if (hiddenNodeIds?.has(ie.localEndpoint)) continue;
      const ghostId = `${GHOST_NODE_PREFIX}${ie.ghostEndpoint}`;

      // Create ghost node if not already created
      if (!ghostNodeMap.has(ghostId)) {
        const ghostNode: RFNode<CanvasNodeData> = {
          id: ghostId,
          type: 'archGhostNode',
          position: { x: 0, y: 0 },
          data: {
            node: { id: ghostId, type: 'ghost', displayName: ie.ghostEndpoint },
            nodeDef: undefined,
            isRef: false,
          },
          selectable: false,
          draggable: false,
          connectable: false,
        };
        ghostNodeMap.set(ghostId, ghostNode);
      }

      // Map inherited edge source/target: localEndpoint is a real node, ghostEndpoint becomes ghost
      const source = ie.direction === 'outbound' ? ie.localEndpoint : ghostId;
      const target = ie.direction === 'outbound' ? ghostId : ie.localEndpoint;

      const protocol = ie.edge.protocol;
      const styleCategory: 'sync' | 'async' | 'default' =
        protocol !== undefined
          ? (PROTOCOL_STYLES[protocol] ?? 'default')
          : 'default';

      rfEdges.push({
        id: `inherited-${ie.edge.from.node}-${ie.edge.to.node}`,
        source,
        target,
        type: 'archEdge',
        selectable: false,
        data: {
          edge: ie.edge,
          styleCategory,
          inherited: true,
        },
      });
    }

    return { inheritedRFEdges: rfEdges, ghostNodes: Array.from(ghostNodeMap.values()) };
  }, [breadcrumb, parentEdges, canvasId, hiddenNodeIds, awaitingFirstPlacement]);

  // Merge inherited edges/ghost nodes and diff-removed ghosts with regular ones
  const allNodes = useMemo(() => {
    const extras = [...ghostNodes, ...removedNodes];
    if (extras.length === 0) return nodes;
    return [...nodes, ...extras];
  }, [nodes, ghostNodes, removedNodes]);

  const allEdges = useMemo(() => {
    const extras = [...inheritedRFEdges, ...removedEdges];
    if (extras.length === 0) return edges;
    return [...edges, ...extras];
  }, [edges, inheritedRFEdges, removedEdges]);

  return { nodes: allNodes, edges: allEdges, placementPending, autoPlacedCount: autoPlaced.size };
}
