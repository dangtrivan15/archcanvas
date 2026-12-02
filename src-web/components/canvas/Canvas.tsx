import { useState, useCallback, useEffect, useRef } from 'react';
import { ReactFlow, Background, BackgroundVariant, Controls, useReactFlow, applyNodeChanges } from "@xyflow/react";
import type { Node as RFNode, Edge as RFEdge, NodeChange, OnSelectionChangeParams, Viewport } from "@xyflow/react";
import { useCanvasRenderer } from "./hooks/useCanvasRenderer";
import { useCanvasKeyboard } from "./hooks/useCanvasKeyboard";
import { useCanvasInteractions } from "./hooks/useCanvasInteractions";
import { useCanvasNavigation } from "./hooks/useCanvasNavigation";
import { NodeRenderer } from "../nodes/NodeRenderer";
import { GhostNodeRenderer } from "../nodes/GhostNodeRenderer";
import { EdgeRenderer } from "../edges/EdgeRenderer";
import { Breadcrumb } from "../shared/Breadcrumb";
import { ContextMenu } from "../shared/ContextMenu";
import type { ContextMenuState } from "../shared/ContextMenu";
import { CommandPalette } from "../shared/CommandPalette";
import { DiffFilterBar } from "./DiffFilterBar";
import { UnavailableCanvas } from "./UnavailableCanvas";
import { ColorLegend } from "./ColorLegend";
import { CreateSubsystemDialog } from "@/components/CreateSubsystemDialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import type { CanvasNodeData, CanvasEdgeData } from "./types";
import { useCanvasStore, zoomToTier } from "@/store/canvasStore";
import { useGraphStore } from "@/store/graphStore";
import { useNavigationStore } from "@/store/navigationStore";
import { useUiStore } from "@/store/uiStore";
import { useToolStore } from "@/store/toolStore";
import { useFileStore } from "@/store/fileStore";
import { resolveAutoFitAction } from "./autoFitAction";
import { computeLayout } from "@/core/layout/elk";
import { remapCrossScopeEdgesForLayout } from "./layoutEdges";
import { setReactFlowInstance } from '@/lib/reactFlowRef';
import { extractInheritedEdges } from "./inheritedEdges";
import { GHOST_NODE_PREFIX } from "./hooks/useCanvasRenderer";

const nodeTypes = { archNode: NodeRenderer, archGhostNode: GhostNodeRenderer };
const edgeTypes = { archEdge: EdgeRenderer };

export function Canvas() {
  const { nodes: storeNodes, edges } = useCanvasRenderer();
  const { diveIn, goUp } = useCanvasNavigation();
  const toolMode = useToolStore((s) => s.mode);

  // ---------------------------------------------------------------------------
  // Local node state for smooth dragging.
  // ReactFlow controlled mode requires ALL changes (including drag positions)
  // to be applied via applyNodeChanges. We sync from the engine store whenever
  // it changes, and apply drag changes locally for smooth visual feedback.
  // ---------------------------------------------------------------------------
  const [rfNodes, setRfNodes] = useState<RFNode<CanvasNodeData>[]>(storeNodes);

  useEffect(() => {
    setRfNodes(storeNodes);
  }, [storeNodes]);

  // -------------------------------------------------------------------------
  // ReactFlow instance — needed by onNodesChange, auto-fit, auto-layout, etc.
  // -------------------------------------------------------------------------
  const reactFlow = useReactFlow();

  useEffect(() => {
    setReactFlowInstance(reactFlow);
  }, [reactFlow]);

  // ---------------------------------------------------------------------------
  // Auto-fit refs — declared before onNodesChange which references pendingFitRef.
  // See the auto-fit effect further down for the logic that populates these.
  // ---------------------------------------------------------------------------
  const mountedWithNodesRef = useRef(storeNodes.length > 0);
  const hasFittedRef = useRef(false);
  const pendingFitRef = useRef<{ type: 'fitView' } | { type: 'restoreViewport'; viewport: Viewport } | null>(null);

  const onNodesChange = useCallback((changes: NodeChange<RFNode<CanvasNodeData>>[]) => {
    // Apply ALL changes locally so ReactFlow can render smooth drag movement
    setRfNodes((nds) => applyNodeChanges(changes, nds));

    // When ReactFlow reports dimension changes, nodes have been measured in the
    // DOM with real width/height. If a fitView/restoreViewport action is pending,
    // execute it now — this is the earliest safe moment.
    if (pendingFitRef.current && changes.some((c) => c.type === 'dimensions')) {
      const pending = pendingFitRef.current;
      pendingFitRef.current = null;
      if (pending.type === 'restoreViewport') {
        reactFlow.setViewport(pending.viewport, { duration: 300 });
      } else {
        reactFlow.fitView({ duration: 300, padding: 0.1 });
      }
    }

    // Commit final position to the engine only when drag ends (creates undo entry)
    // Skip ghost nodes — they are render-only and never saved
    const canvasId = useNavigationStore.getState().currentCanvasId;
    for (const change of changes) {
      if (change.type === 'position' && change.position && !change.dragging && !change.id.startsWith(GHOST_NODE_PREFIX)) {
        useGraphStore.getState().updateNodePosition(canvasId, change.id, change.position);
      }
    }
  }, [reactFlow]);

  // ---------------------------------------------------------------------------
  // Rubber-band selection sync: ReactFlow → Zustand (one-directional).
  // When the user drag-selects nodes on the canvas, ReactFlow fires
  // onSelectionChange with the currently selected nodes. We sync these IDs
  // back to the Zustand store, filtering out ghost nodes which are render-only.
  // ---------------------------------------------------------------------------
  const onSelectionChange = useCallback(({ nodes }: OnSelectionChangeParams) => {
    const ids = nodes
      .map((n) => n.id)
      .filter((id) => !id.startsWith(GHOST_NODE_PREFIX));

    if (ids.length > 0) {
      useCanvasStore.getState().selectNodes(ids);
    }
  }, []);

  // -------------------------------------------------------------------------
  // Delete confirmation state
  // -------------------------------------------------------------------------
  const [pendingDelete, setPendingDelete] = useState<{ label: string; action: () => void } | null>(null);

  // -------------------------------------------------------------------------
  // Command palette state
  // -------------------------------------------------------------------------
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteInitial, setPaletteInitial] = useState('');
  const [paletteMode, setPaletteMode] = useState<'default' | 'subsystem'>('default');
  const [subsystemType, setSubsystemType] = useState<string | null>(null);
  const openPalette = useCallback((prefix = '') => {
    setPaletteInitial(prefix);
    setPaletteOpen(true);
  }, []);
  const closePalette = useCallback(() => {
    setPaletteOpen(false);
    setPaletteMode('default');
  }, []);

  // ---------------------------------------------------------------------------
  // Auto-fit effect: defers fitView/setViewport until onNodesChange reports
  // 'dimensions' events (see refs + onNodesChange above). A safety timeout
  // handles cases where dimensions are already cached.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const saved = useNavigationStore.getState().getSavedViewport(canvasId);
    const action = resolveAutoFitAction(
      hasFittedRef.current,
      storeNodes.length,
      mountedWithNodesRef.current,
      saved,
    );

    if (action.type === 'skip') return;
    hasFittedRef.current = true;

    // Store the pending action — it will be executed when onNodesChange
    // reports 'dimensions' events (confirming real DOM measurements).
    pendingFitRef.current = action;

    // Safety timeout: if dimensions are already cached and ReactFlow does
    // not emit new dimension changes, execute the pending action anyway.
    const safetyTimer = setTimeout(() => {
      const pending = pendingFitRef.current;
      if (!pending) return;
      pendingFitRef.current = null;
      if (pending.type === 'restoreViewport') {
        reactFlow.setViewport(pending.viewport, { duration: 300 });
      } else {
        reactFlow.fitView({ duration: 300, padding: 0.1 });
      }
    }, 500);

    return () => clearTimeout(safetyTimer);
  }, [storeNodes, reactFlow]);

  const handleAutoLayout = useCallback(async () => {
    const navState = useNavigationStore.getState();
    const canvasId = navState.currentCanvasId;
    const loaded = useFileStore.getState().getCanvas(canvasId);
    if (!loaded) return;

    // Build ghost node/edge lists for inherited edges (if in a child canvas)
    const ghostNodes: { id: string }[] = [];
    const ghostEdges: { source: string; target: string }[] = [];

    if (navState.breadcrumb.length > 1 && navState.parentEdges.length > 0) {
      const inherited = extractInheritedEdges(navState.parentEdges, canvasId);
      const seenGhosts = new Set<string>();
      for (const ie of inherited) {
        const ghostId = `${GHOST_NODE_PREFIX}${ie.ghostEndpoint}`;
        if (!seenGhosts.has(ghostId)) {
          ghostNodes.push({ id: ghostId });
          seenGhosts.add(ghostId);
        }
        const source = ie.direction === 'outbound' ? ie.localEndpoint : ghostId;
        const target = ie.direction === 'outbound' ? ghostId : ie.localEndpoint;
        ghostEdges.push({ source, target });
      }
    }

    // Cross-scope endpoints (`@refNode/child`) don't exist in the current
    // canvas's children list and would make ELK throw. Collapse them to the
    // ref-node, drop self-loops, and dedupe before handing off to layout.
    const sanitizedCanvas = {
      ...loaded.data,
      edges: remapCrossScopeEdgesForLayout(loaded.data.edges ?? []),
    };

    let result;
    try {
      result = await computeLayout(sanitizedCanvas, { ghostNodes, ghostEdges });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Auto layout failed:', err);
      useCanvasStore.getState().setLayoutError(`Layout failed: ${message}`);
      return;
    }

    useCanvasStore.getState().setLayoutError(null);
    const gs = useGraphStore.getState();

    for (const [nodeId, position] of result.positions) {
      // Only update real nodes in the store — ghost nodes are render-only
      if (!nodeId.startsWith(GHOST_NODE_PREFIX)) {
        gs.updateNodePosition(canvasId, nodeId, position);
      }
    }

    // Fit view after layout settles
    requestAnimationFrame(() => reactFlow.fitView({ duration: 400, padding: 0.15 }));
  }, [reactFlow]);

  useCanvasKeyboard({ onOpenPalette: openPalette, onAutoLayout: handleAutoLayout, onGoUp: goUp });

  // -------------------------------------------------------------------------
  // Wire custom events dispatched by CommandPalette's ActionProvider and
  // LeftToolbar buttons
  // -------------------------------------------------------------------------
  useEffect(() => {
    const handleFitView = () => reactFlow.fitView({ duration: 300 });
    const handleLayout = () => void handleAutoLayout();
    const handleOpenPalette = (e: Event) => {
      const detail = (e as CustomEvent<{ prefix?: string; mode?: string }>).detail;
      setPaletteMode((detail?.mode as 'default' | 'subsystem') ?? 'default');
      openPalette(detail?.prefix ?? '');
    };
    window.addEventListener('archcanvas:fit-view', handleFitView);
    window.addEventListener('archcanvas:auto-layout', handleLayout);
    window.addEventListener('archcanvas:open-palette', handleOpenPalette);
    return () => {
      window.removeEventListener('archcanvas:fit-view', handleFitView);
      window.removeEventListener('archcanvas:auto-layout', handleLayout);
      window.removeEventListener('archcanvas:open-palette', handleOpenPalette);
    };
  }, [reactFlow, handleAutoLayout, openPalette]);

  // ---------------------------------------------------------------------------
  // Zoom tier tracking — updates CSS class on the wrapper for density control
  // ---------------------------------------------------------------------------
  const zoomTier = useCanvasStore((s) => s.zoomTier);

  const onMoveEnd = useCallback((_event: unknown, viewport: Viewport) => {
    const tier = zoomToTier(viewport.zoom);
    useCanvasStore.getState().setZoomTier(tier);
  }, []);

  const {
    onNodeClick, onEdgeClick,
    onConnect, onConnectStart, onConnectEnd, onPaneClick,
  } = useCanvasInteractions();

  const onNodeDoubleClick = useCallback((_: React.MouseEvent, node: RFNode<CanvasNodeData>) => {
    const nodeData = node.data as CanvasNodeData;
    if (nodeData.isRef) {
      diveIn(node.id, node.position);
    }
  }, [diveIn]);

  // -------------------------------------------------------------------------
  // Context menu state
  // -------------------------------------------------------------------------
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Ref-based flag so the pane click guard can read the current open state
  // without a stale closure (state reads in useCallback would go stale).
  const contextMenuOpenRef = useRef(false);
  useEffect(() => {
    contextMenuOpenRef.current = contextMenu !== null;
  }, [contextMenu]);

  const closeMenu = useCallback(() => setContextMenu(null), []);

  // Guard against ReactFlow's onPaneClick firing through an open context menu
  // overlay and inadvertently clearing the selection. When the menu is open,
  // consume the click by closing the menu instead of passing it to the canvas.
  const onPaneClickGuarded = useCallback(() => {
    if (contextMenuOpenRef.current) {
      setContextMenu(null);
      return;
    }
    onPaneClick();
  }, [onPaneClick]);

  const onPaneContextMenu = useCallback((e: React.MouseEvent | MouseEvent) => {
    e.preventDefault();
    setContextMenu({ target: { kind: 'canvas' }, x: e.clientX, y: e.clientY });
  }, []);

  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: RFNode<CanvasNodeData>) => {
      e.preventDefault();
      useCanvasStore.getState().selectNodes([node.id]);
      const nodeData = node.data as CanvasNodeData;
      const target = nodeData.isRef
        ? { kind: 'refNode' as const, nodeId: node.id, nodeData }
        : { kind: 'inlineNode' as const, nodeId: node.id, nodeData };
      setContextMenu({ target, x: e.clientX, y: e.clientY });
    },
    [],
  );

  const onEdgeContextMenu = useCallback(
    (e: React.MouseEvent, edge: RFEdge<CanvasEdgeData>) => {
      e.preventDefault();
      const edgeData = edge.data as CanvasEdgeData;
      setContextMenu({ target: { kind: 'edge', edgeData }, x: e.clientX, y: e.clientY });
    },
    [],
  );

  // -------------------------------------------------------------------------
  // Menu action handlers
  // -------------------------------------------------------------------------

  const handleCanvasFitView = useCallback(() => {
    reactFlow.fitView({ duration: 300 });
  }, [reactFlow]);

  const handleNodeEditProperties = useCallback((nodeId: string) => {
    useCanvasStore.getState().selectNodes([nodeId]);
    useUiStore.getState().openRightPanel();
  }, []);

  const handleNodeAddNote = useCallback((nodeId: string) => {
    // Select the node and open the right panel — Notes tab switching is a
    // future enhancement (the panel defaults to the Properties tab for now).
    useCanvasStore.getState().selectNodes([nodeId]);
    useUiStore.getState().openRightPanel();
  }, []);

  const handleNodeDelete = useCallback((nodeId: string) => {
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const canvas = useFileStore.getState().getCanvas(canvasId);
    const node = canvas?.data.nodes?.find((n) => n.id === nodeId);
    const label = (node && 'displayName' in node ? node.displayName : node?.id) ?? 'this node';
    setPendingDelete({
      label,
      action: () => {
        useCanvasStore.getState().selectNodes([nodeId]);
        useCanvasStore.getState().deleteSelection(canvasId);
      },
    });
  }, []);

  const handleRefNodeDiveIn = useCallback((nodeId: string) => {
    diveIn(nodeId);
  }, [diveIn]);

  const handleEdgeEdit = useCallback((edgeData: CanvasEdgeData) => {
    const { from, to } = edgeData.edge;
    useCanvasStore.getState().selectEdge(from.node, to.node);
    useUiStore.getState().openRightPanel();
  }, []);

  const handleEdgeDelete = useCallback((edgeData: CanvasEdgeData) => {
    const canvasId = useNavigationStore.getState().currentCanvasId;
    const label = `${edgeData.edge.from.node} → ${edgeData.edge.to.node}`;
    setPendingDelete({
      label,
      action: () => {
        useGraphStore.getState().removeEdge(canvasId, edgeData.edge.from.node, edgeData.edge.to.node);
      },
    });
  }, []);

  return (
    <div
      data-testid="main-canvas"
      className={`relative h-full w-full zoom-tier-${zoomTier}`}
    >
      <Breadcrumb />
      <UnavailableCanvas />
      <DiffFilterBar />
      <ReactFlow
        nodes={rfNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        proOptions={{ hideAttribution: true }}
        // Disable ReactFlow's internal Backspace/Delete handler. Our own
        // useCanvasKeyboard hook handles deletion with a confirmation dialog;
        // ReactFlow's default would dispatch 'remove' NodeChanges that would
        // visually remove a node from rfNodes without committing through the
        // engine — exactly the symptom of the disappearing-node bug if a stray
        // Backspace fires (e.g., WKWebView synthesizing it from gestures).
        deleteKeyCode={null}
        panOnDrag={toolMode === 'pan' ? true : [1, 2]}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        nodesDraggable={toolMode === 'select'}
        nodesConnectable={toolMode === 'select'}
        selectionOnDrag={toolMode === 'select'}
        onNodesChange={onNodesChange}
        onSelectionChange={onSelectionChange}
        onMoveEnd={onMoveEnd}
        onNodeClick={onNodeClick}
        onNodeDoubleClick={onNodeDoubleClick}
        onEdgeClick={onEdgeClick}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        onPaneClick={onPaneClickGuarded}
        onPaneContextMenu={onPaneContextMenu}
        onNodeContextMenu={onNodeContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} />
        <Controls />
      </ReactFlow>

      <ColorLegend />

      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          onClose={closeMenu}
          onCanvasFitView={handleCanvasFitView}
          onNodeEditProperties={handleNodeEditProperties}
          onNodeAddNote={handleNodeAddNote}
          onNodeDelete={handleNodeDelete}
          onRefNodeDiveIn={handleRefNodeDiveIn}
          onEdgeEdit={handleEdgeEdit}
          onEdgeDelete={handleEdgeDelete}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        initialInput={paletteInitial}
        mode={paletteMode}
        onSelectSubsystemType={(type) => setSubsystemType(type)}
      />

      {subsystemType && (
        <CreateSubsystemDialog
          open={!!subsystemType}
          type={subsystemType}
          onClose={() => setSubsystemType(null)}
        />
      )}

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Delete</AlertDialogTitle>
            <AlertDialogDescription>
              Delete <strong>{pendingDelete?.label}</strong>? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                pendingDelete?.action();
                setPendingDelete(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
