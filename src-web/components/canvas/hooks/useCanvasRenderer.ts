import { useCallback, useEffect, useMemo } from 'react';
import { useSession } from '@/session';
import type { Node as RFNode, Edge as RFEdge } from '@xyflow/react';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useDiffStore } from '@/store/diffStore';
import { useBaseStore } from '@/store/baseStore';
import { useCombined, viewsOf } from '@/store/combinedCanvas';
import { usePlacementStore } from '@/store/placementStore';
import { useNodeSizeStore } from '@/store/nodeSizeStore';
import { useFrameModel } from '@/store/frameModel';
import { edgeKey } from '@/core/diff/engine';
import { edgeRefKey } from '@/core/graph/engine';
import { placementKey } from '@/core/layout/placement';
import type { Box } from '@/core/frames/types';
import { atSpots } from '@/core/frames/emptied';
import { isBaseNode } from '@/core/graph/combined';
import { isBaseOwnedEntry, isPatchCanvas } from '@/storage/patchCanvases';
import { type CanvasNodeData, type CanvasEdgeData, PROTOCOL_STYLES } from '../types';
import { extractInheritedEdges } from '../inheritedEdges';
import { buildLayoutInput, GHOST_NODE_PREFIX, baseStageId, framedZonesOf, layoutGroupsOf, layoutView } from '../layoutInput';
import {
  mapCanvasNodes,
  mapCanvasEdges,
  mapRemovedNodes,
  mapRemovedEdges,
  layoutFrames,
  placeFrames,
} from '../mapCanvasData';

export { GHOST_NODE_PREFIX };

type Placed = ReadonlyMap<string, { x: number; y: number }>;
const NO_POSITIONS: Placed = new Map();
const NO_RECTS: ReadonlyMap<string, Box> = new Map();

export function useCanvasRenderer(): {
  nodes: RFNode<CanvasNodeData>[];
  edges: RFEdge<CanvasEdgeData>[];
  /** Positionless nodes exist and their placement has not finished for the current canvas data. */
  placementPending: boolean;
  /** Drawn nodes whose position came from auto-placement. */
  autoPlacedCount: number;
} {
  const session = useSession();
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const canvas = useFileStore((s) => s.getCanvas(canvasId));
  // The store's `resolve` never changes, so subscribing to it would map nodes only once. The
  // registry object is replaced on every rebuild: a project's own types load after it opens, and
  // the NodeDef watcher reloads them. Rebuilds are rare, so re-mapping on each one is cheap.
  const registry = useRegistryStore((s) => s.registry);
  const resolve = useCallback((type: string) => registry?.resolve(type), [registry]);
  // NOTE: selectedNodeIds is intentionally NOT subscribed here. Each NodeRenderer subscribes
  // to its own selection state directly from canvasStore, so a click does not map every node
  // again. A subscription here once caused disappearing nodes on WebKit (ReactFlow error #015).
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
    () => (combined ? viewsOf(session, ownCanvasesRef) : ownCanvasesRef),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, ownCanvasesRef, combined !== undefined, baseVersion],
  );
  const view = combined?.canvas ?? canvas?.data;

  // Undefined while an extending project's base isn't ready: zones are then drawn as nodes.
  const frameModel = useFrameModel(canvasId);
  const hasFrames = (frameModel?.frames.size ?? 0) > 0;
  // Placement lays zones out round their members, and never places a zone that has any.
  const groups = useMemo(() => layoutGroupsOf(frameModel), [frameModel]);
  const framed = useMemo(() => framedZonesOf(frameModel), [frameModel]);
  // A zone that has just lost its last member stays where its frame was, rather than jumping to an
  // old stored spot or to a placement below everything. Shown like a push, so the next write saves it.
  const emptied = useMemo(() => {
    const spots = frameModel && session.placement.getState().emptiedSpots(canvasId, frameModel, view?.nodes ?? []);
    return spots && spots.size > 0 ? spots : NO_POSITIONS;
  }, [session, canvasId, frameModel, view]);
  // The canvas as drawn and placed: `view` with those zones at their spots.
  const shown = useMemo(() => atSpots(view, emptied), [view, emptied]);

  // Diff overlay state — only subscribe to canvas diff when enabled
  const canvasDiff = useDiffStore((s) => s.enabled ? s.canvasDiffs.get(canvasId) : undefined);
  const baseCanvas = useDiffStore((s) => s.enabled ? s.baseCanvases.get(canvasId) : undefined);
  const showRemoved = useDiffStore((s) => s.filter.showRemoved);
  const diffEnabled = useDiffStore((s) => s.enabled);

  // What marks nodes and edges: the git overlay while it is on, else this project's changes to its base.
  const marks = diffEnabled ? canvasDiff : combined?.diff;

  // The base's own nodes: drawn where the base puts them, and never moved from here.
  // Before the base is ready, they are the patch entries without `add: true`.
  const isPatch = useFileStore((s) => !!s.project && isPatchCanvas(s.project, canvasId));
  const baseNodeIds = useMemo(() => {
    if (combined) return new Set((combined.canvas.nodes ?? []).filter((n) => isBaseNode(combined, n.id)).map((n) => n.id));
    const project = session.file.getState().project;
    if (!isPatch || !project) return undefined;
    const ids = (view?.nodes ?? []).filter((n) => isBaseOwnedEntry(project, canvasId, n)).map((n) => n.id);
    return ids.length > 0 ? new Set(ids) : undefined;
  }, [session, combined, isPatch, view, canvasId]);

  // Placement of nodes that have no `position`, in two stages for a combined canvas.
  // Stage 1 lays the base out on its own, so its nodes land where they do when the
  // base is opened by itself. Stage 2 is the same placement as for any canvas, with
  // every base node fixed where stage 1 left it, so only this project's nodes move.
  const stage1Id = baseStageId(canvasId);
  const stage1Input = useMemo(() => {
    if (!combined || !baseOfCanvas) return null;
    const free = new Set<string>();
    for (const n of combined.canvas.nodes ?? []) if (!n.position && baseNodeIds?.has(n.id)) free.add(n.id);
    for (const [id, d] of combined.diff.nodes) if (d.status === 'removed') free.add(id);
    if (!(baseOfCanvas.nodes ?? []).some((n) => !n.position && free.has(n.id))) return null;
    // A zone is framed here by any member that is a base node, whichever file lists it. Members
    // the project adds are not base nodes, so they cannot change the base-alone placement: base
    // nodes would otherwise move when the project adds to a zone.
    const baseIds = new Set((baseOfCanvas.nodes ?? []).map((n) => n.id));
    const baseFramed = framedZonesOf(frameModel, (id) => baseIds.has(id));
    return buildLayoutInput(baseOfCanvas, canvasId, breadcrumb, parentEdges, groups, baseFramed);
  }, [combined, baseOfCanvas, baseNodeIds, canvasId, breadcrumb, parentEdges, groups, frameModel]);
  const stage1Key = useMemo(() => (stage1Input ? placementKey(stage1Input) : null), [stage1Input]);
  const stage1Result = usePlacementStore((s) => s.results.get(stage1Id));
  const stage1Current = stage1Key === null || stage1Result?.key === stage1Key;

  useEffect(() => {
    if (stage1Input) session.placement.getState().ensure(stage1Id, stage1Input);
  }, [session, stage1Id, stage1Input]);

  // Stage 2 waits for stage 1, or it would treat the base's positionless nodes as its own.
  const layoutInput = useMemo(() => {
    if (!shown) return null;
    if (!combined) return buildLayoutInput(shown, canvasId, breadcrumb, parentEdges, groups, framed);
    if (!stage1Current) return null;
    const stage2 = atSpots(layoutView(combined, stage1Result?.positions), emptied);
    return buildLayoutInput(stage2, canvasId, breadcrumb, parentEdges, groups, framed);
  }, [shown, emptied, combined, stage1Current, stage1Result, canvasId, breadcrumb, parentEdges, groups, framed]);
  const key = useMemo(() => (layoutInput ? placementKey(layoutInput) : null), [layoutInput]);
  const result = usePlacementStore((s) => s.results.get(canvasId));

  useEffect(() => {
    if (layoutInput) session.placement.getState().ensure(canvasId, layoutInput);
  }, [session, canvasId, layoutInput]);

  // A fully positioned canvas has no `placed` map: nothing is hidden, nothing is async.
  // While a newer placement runs, the previous result keeps the nodes it knows on screen.
  const placed: Placed | undefined = useMemo(() => {
    if (!combined) return key === null ? undefined : (result?.positions ?? NO_POSITIONS);
    if (key === null && stage1Key === null) return undefined;
    const merged = new Map<string, { x: number; y: number }>();
    for (const n of shown?.nodes ?? []) {
      if (!n.position && baseNodeIds?.has(n.id)) {
        const p = stage1Result?.positions.get(n.id);
        if (p) merged.set(n.id, p);
      }
    }
    for (const [id, p] of result?.positions ?? NO_POSITIONS) merged.set(id, p);
    return merged;
  }, [combined, key, stage1Key, shown, baseNodeIds, stage1Result, result]);
  const placementPending = (key !== null && result?.key !== key) || !stage1Current;
  // First entry to this canvas, nothing placed yet: draw none of it, so the view
  // that frames the canvas on entry sees every node and edge at once.
  const awaitingFirstPlacement =
    placementPending && (stage1Current ? result === undefined : stage1Result === undefined);

  const { hiddenNodeIds, autoPlaced } = useMemo(() => {
    if (!placed) return { hiddenNodeIds: undefined, autoPlaced: NO_POSITIONS };
    const hidden = new Set<string>();
    const drawn = new Map<string, { x: number; y: number }>();
    for (const n of shown?.nodes ?? []) {
      if (n.position) continue;
      const p = placed.get(n.id);
      if (p) drawn.set(n.id, p);
      else hidden.add(n.id);
    }
    return { hiddenNodeIds: hidden, autoPlaced: drawn as Placed };
  }, [shown, placed]);

  // Publish what is drawn so a position write can pin it. Not subscribed to: this hook writes it.
  const hasPlaced = placed !== undefined;
  useEffect(() => {
    if (hasPlaced) session.placement.getState().setDisplayed(canvasId, autoPlaced);
  }, [session, canvasId, hasPlaced, autoPlaced]);

  const baseNodes = useMemo<RFNode<CanvasNodeData>[]>(
    () => mapCanvasNodes({
      canvas: awaitingFirstPlacement ? undefined : shown,
      resolve,
      canvasesRef,
      diff: marks,
      placed,
      fixedNodeIds: baseNodeIds,
      frames: frameModel,
    }),
    [shown, resolve, canvasesRef, marks, placed, awaitingFirstPlacement, baseNodeIds, frameModel],
  );

  // Frames are drawn round their members' measured boxes. A size change re-lays frames and pushes
  // only, so every other node keeps its object (and ReactFlow its `measured`). A canvas without
  // zones doesn't subscribe to sizes at all.
  const sizes = useNodeSizeStore((s) => (hasFrames ? s.sizes.get(canvasId) : undefined));
  const layout = useMemo(
    () => (hasFrames ? layoutFrames(frameModel!, baseNodes, sizes, baseNodeIds) : undefined),
    [hasFrames, frameModel, baseNodes, sizes, baseNodeIds],
  );
  const nodes = useMemo(() => placeFrames(baseNodes, layout), [baseNodes, layout]);

  // A zone with members is never placed, so it stays among the waiting nodes. Its edges are drawn
  // once its frame has a rectangle, as the frame is.
  const edgeHiddenIds = useMemo(() => {
    if (!hiddenNodeIds || !layout) return hiddenNodeIds;
    const framed = [...hiddenNodeIds].filter((id) => layout.rects.has(id));
    if (framed.length === 0) return hiddenNodeIds;
    const out = new Set(hiddenNodeIds);
    for (const id of framed) out.delete(id);
    return out;
  }, [hiddenNodeIds, layout]);

  // Pushes are shown, not written: the next position write saves them, emptied zones' spots
  // included (a push of an empty frame wins: it is where the frame is drawn). Not subscribed to:
  // this hook writes it.
  useEffect(() => {
    const pushed = layout?.pushed ?? NO_POSITIONS;
    session.placement.getState().setPushed(canvasId, emptied.size > 0 ? new Map([...emptied, ...pushed]) : pushed);
  }, [session, canvasId, layout, emptied]);

  // Where each frame was drawn, from the stored positions, so a zone that loses its last member keeps its spot.
  useEffect(() => {
    if (frameModel) session.placement.getState().rememberFrames(canvasId, frameModel, view?.nodes ?? [], layout?.rects ?? NO_RECTS);
  }, [session, canvasId, frameModel, view, layout]);

  const edges = useMemo<RFEdge<CanvasEdgeData>[]>(
    () => mapCanvasEdges({
      canvas: awaitingFirstPlacement ? undefined : view,
      selectedEdgeKeys,
      diff: marks,
      hiddenNodeIds: edgeHiddenIds,
      resolve,
    }),
    [view, selectedEdgeKeys, marks, edgeHiddenIds, awaitingFirstPlacement, resolve],
  );

  // Ghost nodes/edges for removed items (from the base canvas, not in current)
  const drawFrames = frameModel !== undefined;
  const { removedNodes, removedEdges } = useMemo(() => {
    const none = { removedNodes: [] as RFNode<CanvasNodeData>[], removedEdges: [] as RFEdge<CanvasEdgeData>[] };
    let ghosts = none;
    // Nothing is drawn yet: a ghost alone, or an edge to a node not drawn, would be misleading.
    if (awaitingFirstPlacement) return ghosts;
    if (diffEnabled) {
      if (showRemoved) {
        ghosts = {
          removedNodes: mapRemovedNodes({ diff: canvasDiff, baseCanvas, resolve, drawFrames, sizes }),
          removedEdges: mapRemovedEdges({ diff: canvasDiff, baseCanvas }),
        };
      }
    } else if (combined) {
      ghosts = {
        removedNodes: mapRemovedNodes({ diff: combined.diff, baseCanvas: baseOfCanvas, resolve, placed: stage1Result?.positions, drawFrames, sizes }),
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
      removedEdges: ghosts.removedEdges.filter(
        (e) => (!e.data || !presentEdges.has(edgeKey(e.data.edge)))
          && !edgeHiddenIds?.has(e.source) && !edgeHiddenIds?.has(e.target),
      ),
    };
  }, [diffEnabled, showRemoved, canvasDiff, baseCanvas, resolve, combined, baseOfCanvas, awaitingFirstPlacement, stage1Result, edgeHiddenIds, drawFrames, sizes]);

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
      if (edgeHiddenIds?.has(ie.localEndpoint)) continue;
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
        id: `inherited-${edgeRefKey(ie.edge)}`,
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
  }, [breadcrumb, parentEdges, canvasId, edgeHiddenIds, awaitingFirstPlacement]);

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
