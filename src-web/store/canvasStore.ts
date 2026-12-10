import { create } from 'zustand';
import type { EdgeEndpoint } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import { edgeRefKey, type EdgeRef } from '@/core/graph/engine';
import { serializeSelection, deserializeForPaste } from '@/core/graph/clipboard';
import { useGraphStore, ensureOwnPatch } from './graphStore';
import { useHistoryStore } from './historyStore';
import { useFileStore } from './fileStore';
import { useClipboardStore } from './clipboardStore';
import { usePlacementStore } from './placementStore';
import type { Canvas } from '@/types';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';
import { getCombined, viewOf } from './combinedCanvas';
import { patchCheckNewId, patchRemoveEdge, patchRemoveNode } from '@/core/graph/patchEdit';
import { nodeOrigin } from '@/core/graph/combined';

/**
 * The canvas a copy is taken from, with each drawn position filled in: the combined
 * canvas when the canvas has one (so a base node can be copied), else the file's data.
 */
function copyable(canvasId: string, ids: Set<string>): Set<string> {
  const combined = getCombined(canvasId);
  if (!combined) return ids;
  const out = new Set<string>();
  for (const id of ids) {
    const node = (combined.canvas.nodes ?? []).find((n) => n.id === id);
    // The base's subsystems stay where they are: a copy would carry the base's file name as its ref.
    if (node && 'ref' in node && nodeOrigin(combined, id) !== 'added') continue;
    out.add(id);
  }
  return out;
}

/** The edges `keys` name, each once, on the canvas drawn for `canvasId`: the combined canvas when it has one, else the file's data. */
function edgesByKey(canvasId: string, keys: Set<string>): EdgeRef[] {
  const shown = getCombined(canvasId)?.canvas ?? useFileStore.getState().getCanvas(canvasId)?.data;
  const edges = shown?.edges ?? [];
  return [...keys].flatMap((key) => edges.find((e) => edgeRefKey(e) === key) ?? []);
}

function copySource(canvasId: string): Canvas | undefined {
  const combined = getCombined(canvasId);
  if (combined) return withDrawnPositions(combined.canvas, canvasId, true);
  const own = useFileStore.getState().getCanvas(canvasId);
  return own && withDrawnPositions(own.data, canvasId);
}

/**
 * The canvas with each positionless node given the spot it is drawn at, so a
 * copy of an auto-placed node lands next to it (and gets pinned) instead of
 * carrying no position.
 */
function withDrawnPositions(canvas: Canvas, canvasId: string, fromCombined = false): Canvas {
  const shown = usePlacementStore.getState().displayed.get(canvasId);
  if (!shown || shown.size === 0) return canvas;
  const project = useFileStore.getState().project;
  const combined = getCombined(canvasId);
  return {
    ...canvas,
    nodes: (canvas.nodes ?? []).map((n) => {
      // A copy of a combined node is an added node: it may carry the spot its original is drawn at.
      const baseOwned = !fromCombined && project !== null && isBaseOwnedEntry(project, canvasId, n, combined);
      const p = n.position || baseOwned ? undefined : shown.get(n.id);
      return p ? { ...n, position: { ...p } } : n;
    }),
  };
}

export type ZoomTier = 'far' | 'medium' | 'close';

/** Convert a raw zoom level to one of the three display density tiers. */
export function zoomToTier(zoom: number): ZoomTier {
  if (zoom < 0.4) return 'far';
  if (zoom <= 0.75) return 'medium';
  return 'close';
}

interface CanvasStoreState {
  selectedNodeIds: Set<string>;
  selectedEdgeKeys: Set<string>; // edgeRefKey of each selected edge
  draftEdge: { from: EdgeEndpoint } | null;
  highlightedEdgeIds: string[];
  zoomTier: ZoomTier;
  /** Transient error surfaced by auto-layout; cleared on next successful run. */
  layoutError: string | null;

  selectNodes(ids: string[]): void;
  selectEdge(edge: EdgeRef): void;
  clearSelection(): void;
  startDraftEdge(from: EdgeEndpoint): void;
  completeDraftEdge(canvasId: string, to: EdgeEndpoint, fromOverride?: EdgeEndpoint): EngineResult;
  cancelDraftEdge(): void;
  deleteSelection(canvasId: string): EngineResult | null;
  copySelection(canvasId: string): void;
  cutSelection(canvasId: string): void;
  pasteFromClipboard(canvasId: string): EngineResult | null;
  duplicateSelection(canvasId: string): EngineResult | null;
  highlightEdges(edgeIds: string[]): void;
  clearHighlight(): void;
  setZoomTier(tier: ZoomTier): void;
  setLayoutError(error: string | null): void;
}

export const useCanvasStore = create<CanvasStoreState>((set, get) => ({
  selectedNodeIds: new Set(),
  selectedEdgeKeys: new Set(),
  draftEdge: null,
  highlightedEdgeIds: [],
  zoomTier: 'close' as ZoomTier,
  layoutError: null,

  selectNodes(ids) {
    set({ selectedNodeIds: new Set(ids), selectedEdgeKeys: new Set() });
  },

  selectEdge(edge) {
    set({ selectedEdgeKeys: new Set([edgeRefKey(edge)]), selectedNodeIds: new Set() });
  },

  clearSelection() {
    set({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
  },

  startDraftEdge(from) {
    set({ draftEdge: { from } });
  },

  completeDraftEdge(canvasId, to, fromOverride) {
    const { draftEdge } = get();
    const fromEndpoint = fromOverride ?? draftEdge?.from ?? { node: '' };
    // Always clear draftEdge regardless of outcome
    set({ draftEdge: null });
    // Drawing picks no ports, so a second edge between nodes already joined in this
    // direction would be written under the first one, where nobody can see it.
    const joined = (viewOf(canvasId)?.edges ?? []).some((e) => e.from.node === fromEndpoint.node && e.to.node === to.node);
    if (joined && fromEndpoint.port === undefined && to.port === undefined) {
      return { ok: false, error: { code: 'DUPLICATE_EDGE', from: fromEndpoint.node, to: to.node } };
    }
    return useGraphStore.getState().addEdge(canvasId, { from: fromEndpoint, to });
  },

  cancelDraftEdge() {
    set({ draftEdge: null });
  },

  deleteSelection(canvasId) {
    const { selectedNodeIds, selectedEdgeKeys } = get();
    const gs = useGraphStore.getState();
    const hs = useHistoryStore.getState();
    let firstFailure: EngineResult | null = null;
    // Looked up before anything is removed: an edge a removed node takes along is still tried, and reported.
    const selectedEdges = edgesByKey(canvasId, selectedEdgeKeys);

    // A first edit in a base subsystem creates its patch file before the batch, never inside it.
    const refused =
      selectedNodeIds.size + selectedEdges.length === 0
        ? null
        : ensureOwnPatch(canvasId, (ctx) => {
            const results = [
              ...[...selectedNodeIds].map((id) => patchRemoveNode(ctx, id)),
              ...selectedEdges.map((edge) => patchRemoveEdge(ctx, edge)),
            ];
            return results.some((r) => r.ok) ? null : results[0];
          });
    if (refused) return refused;

    // Batch all deletions so they produce a single undo entry
    hs.beginBatch();
    try {
      for (const nodeId of selectedNodeIds) {
        const result = gs.removeNode(canvasId, nodeId);
        if (!result.ok && firstFailure === null) {
          firstFailure = result;
        }
      }

      for (const edge of selectedEdges) {
        const result = gs.removeEdge(canvasId, edge);
        if (!result.ok && firstFailure === null) {
          firstFailure = result;
        }
      }
    } finally {
      hs.commitBatch();
    }

    set({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
    return firstFailure;
  },

  copySelection(canvasId) {
    const { selectedNodeIds } = get();
    if (selectedNodeIds.size === 0) return;

    const source = copySource(canvasId);
    if (!source) return;

    const payload = serializeSelection(source, copyable(canvasId, selectedNodeIds), canvasId);
    // With nothing copyable the clipboard is emptied, so a later paste never inserts an older copy.
    if (payload) useClipboardStore.getState().setPayload(payload);
    else useClipboardStore.getState().clear();
  },

  cutSelection(canvasId) {
    const { selectedNodeIds } = get();
    if (selectedNodeIds.size === 0) return;

    // Copy first, then delete only what was copied.
    get().copySelection(canvasId);
    const copied = useClipboardStore.getState().payload?.nodes.length
      ? copyable(canvasId, selectedNodeIds)
      : new Set<string>();
    if (copied.size === 0) return;
    set({ selectedNodeIds: copied });
    get().deleteSelection(canvasId);
  },

  pasteFromClipboard(canvasId) {
    const payload = useClipboardStore.getState().payload;
    if (!payload) return null;

    const { nodes, edges } = deserializeForPaste(payload);
    const gs = useGraphStore.getState();
    const hs = useHistoryStore.getState();
    let firstFailure: EngineResult | null = null;

    // Only when at least one copy can be added; a refused or empty paste creates nothing.
    const refused = ensureOwnPatch(canvasId, (ctx) => {
      if (nodes.length === 0) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: '' } };
      const clashes = nodes.map((n) => patchCheckNewId(ctx, n.id));
      return clashes.some((r) => r === null) ? null : clashes[0];
    });
    if (refused) return refused;

    hs.beginBatch();
    try {
      for (const node of nodes) {
        const result = gs.addNode(canvasId, node);
        if (!result.ok && firstFailure === null) {
          firstFailure = result;
        }
      }

      for (const edge of edges) {
        const result = gs.addEdge(canvasId, edge);
        if (!result.ok && firstFailure === null) {
          firstFailure = result;
        }
      }
    } finally {
      hs.commitBatch();
    }

    // Select the newly pasted nodes
    set({
      selectedNodeIds: new Set(nodes.map((n) => n.id)),
      selectedEdgeKeys: new Set(),
    });

    return firstFailure;
  },

  duplicateSelection(canvasId) {
    const { selectedNodeIds } = get();
    if (selectedNodeIds.size === 0) return null;

    const source = copySource(canvasId);
    if (!source) return null;

    const payload = serializeSelection(source, copyable(canvasId, selectedNodeIds), canvasId);
    if (!payload) return null;

    const { nodes, edges } = deserializeForPaste(payload);
    const gs = useGraphStore.getState();
    const hs = useHistoryStore.getState();
    let firstFailure: EngineResult | null = null;

    // Only when at least one copy can be added; a refused or empty paste creates nothing.
    const refused = ensureOwnPatch(canvasId, (ctx) => {
      if (nodes.length === 0) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: '' } };
      const clashes = nodes.map((n) => patchCheckNewId(ctx, n.id));
      return clashes.some((r) => r === null) ? null : clashes[0];
    });
    if (refused) return refused;

    hs.beginBatch();
    try {
      for (const node of nodes) {
        const result = gs.addNode(canvasId, node);
        if (!result.ok && firstFailure === null) {
          firstFailure = result;
        }
      }

      for (const edge of edges) {
        const result = gs.addEdge(canvasId, edge);
        if (!result.ok && firstFailure === null) {
          firstFailure = result;
        }
      }
    } finally {
      hs.commitBatch();
    }

    // Select the newly duplicated nodes
    set({
      selectedNodeIds: new Set(nodes.map((n) => n.id)),
      selectedEdgeKeys: new Set(),
    });

    return firstFailure;
  },

  highlightEdges(edgeIds) {
    set({ highlightedEdgeIds: edgeIds });
  },

  clearHighlight() {
    set({ highlightedEdgeIds: [] });
  },

  setZoomTier(tier) {
    if (get().zoomTier !== tier) {
      set({ zoomTier: tier });
    }
  },

  setLayoutError(error) {
    set({ layoutError: error });
  },
}));
