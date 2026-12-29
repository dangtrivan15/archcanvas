import { useCallback } from 'react';
import type { Node as RFNode, Connection } from '@xyflow/react';
import { useSession } from '@/session';
import { edgeRefKey } from '@/core/graph/engine';
import { viewOf } from '@/store/combinedCanvas';
import { NO_TYPES } from '@/core/graph/jobs';
import { drawnEnd } from '../jobHandles';
import { isMultiSelectClick } from '../multiSelect';
import type { CanvasEdgeData, CanvasNodeData } from '../types';

export function useCanvasInteractions() {
  const session = useSession();

  // NOTE: onNodesChange is handled in Canvas.tsx (needs applyNodeChanges +
  // local state for smooth drag). This hook only handles click/connect events.

  // ReactFlow has already acted on the click by the keys it is given (MULTI_SELECT_KEYS); the store
  // goes the same way, so the two selections stay the same.
  const onNodeClick = useCallback((event: React.MouseEvent, node: RFNode<CanvasNodeData>) => {
    if (isMultiSelectClick(event)) {
      // Toggle-additive: add or remove this node from the current selection
      const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
      // If there are selected edges, clear them and start fresh with node selection
      if (selectedEdgeKeys.size > 0) {
        session.canvas.getState().selectNodes([node.id]);
        return;
      }
      const next = new Set(selectedNodeIds);
      if (next.has(node.id)) {
        next.delete(node.id);
      } else {
        next.add(node.id);
      }
      session.canvas.getState().selectNodes([...next]);
    } else {
      session.canvas.getState().selectNodes([node.id]);
    }
  }, [session]);

  const onEdgeClick = useCallback(
    (event: React.MouseEvent, rfEdge: { data?: CanvasEdgeData }) => {
      const edge = rfEdge.data?.edge;
      if (!edge) return;
      if (isMultiSelectClick(event)) {
        // Toggle-additive: add or remove this edge from the current selection
        const { selectedEdgeKeys, selectedNodeIds } = session.canvas.getState();
        // If there are selected nodes, clear them and start fresh with edge selection
        if (selectedNodeIds.size > 0) {
          session.canvas.getState().selectEdge(edge);
          return;
        }
        const edgeKey = edgeRefKey(edge);
        const next = new Set(selectedEdgeKeys);
        if (next.has(edgeKey)) {
          next.delete(edgeKey);
        } else {
          next.add(edgeKey);
        }
        // Use setState directly for multi-edge selection (selectEdge only accepts a single edge)
        session.canvas.setState({ selectedEdgeKeys: next, selectedNodeIds: new Set() });
      } else {
        session.canvas.getState().selectEdge(edge);
      }
    },
    [session],
  );

  const onConnect = useCallback((connection: Connection) => {
    if (connection.source && connection.target) {
      const canvasId = session.navigation.getState().currentCanvasId;
      const nodes = viewOf(session, canvasId)?.nodes ?? [];
      const registry = session.types.getState().registry ?? NO_TYPES;
      const end = (id: string, handle: string | null | undefined, side: 'source' | 'target') =>
        drawnEnd(nodes.find((n) => n.id === id), id, handle, side, registry);
      session.canvas.getState().completeDraftEdge(
        canvasId,
        end(connection.target, connection.targetHandle, 'target'),
        end(connection.source, connection.sourceHandle, 'source'),
      );
    }
  }, [session]);

  const onConnectStart = useCallback(
    (_: MouseEvent | TouchEvent, params: { nodeId: string | null }) => {
      if (params.nodeId) {
        session.canvas.getState().startDraftEdge({ node: params.nodeId });
      }
    },
    [session],
  );

  const onConnectEnd = useCallback(() => {
    const { draftEdge } = session.canvas.getState();
    if (draftEdge) {
      session.canvas.getState().cancelDraftEdge();
    }
  }, [session]);

  const onPaneClick = useCallback(() => {
    session.canvas.getState().clearSelection();
    session.canvas.getState().clearHighlight();
  }, [session]);

  return {
    onNodeClick, onEdgeClick,
    onConnect, onConnectStart, onConnectEnd, onPaneClick,
  };
}
