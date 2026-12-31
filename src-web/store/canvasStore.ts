import { createStore, type StoreApi } from 'zustand';
import type { Edge, EdgeEndpoint, Node } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import { edgeRefKey, type EdgeRef } from '@/core/graph/engine';
import { serializeSelection, deserializeForPaste } from '@/core/graph/clipboard';
import { ensureOwnPatch } from './graphStore';
import { createInFrames } from './frameWrites';
import type { Canvas } from '@/types';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';
import { getCombined, viewOf } from './combinedCanvas';
import { patchRemoveEdge, patchRemoveNode } from '@/core/graph/patchEdit';
import { nodeOrigin } from '@/core/graph/combined';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';

/**
 * The canvas a copy is taken from, with each drawn position filled in: the combined
 * canvas when the canvas has one (so a base node can be copied), else the file's data.
 */
function copyable(session: Session, canvasId: string, ids: Set<string>): Set<string> {
  const combined = getCombined(session, canvasId);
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
function edgesByKey(session: Session, canvasId: string, keys: Set<string>): EdgeRef[] {
  const shown = getCombined(session, canvasId)?.canvas ?? session.file.getState().getCanvas(canvasId)?.data;
  const edges = shown?.edges ?? [];
  return [...keys].flatMap((key) => edges.find((e) => edgeRefKey(e) === key) ?? []);
}

function copySource(session: Session, canvasId: string): Canvas | undefined {
  const combined = getCombined(session, canvasId);
  if (combined) return withDrawnPositions(session, combined.canvas, canvasId, true);
  const own = session.file.getState().getCanvas(canvasId);
  return own && withDrawnPositions(session, own.data, canvasId);
}

/**
 * The canvas with each positionless node given the spot it is drawn at, so a
 * copy of an auto-placed node lands next to it (and gets pinned) instead of
 * carrying no position.
 */
function withDrawnPositions(session: Session, canvas: Canvas, canvasId: string, fromCombined = false): Canvas {
  const shown = session.placement.getState().displayed.get(canvasId);
  if (!shown || shown.size === 0) return canvas;
  const project = session.file.getState().project;
  const combined = getCombined(session, canvasId);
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

/** Creates copies the way every new node is created (asking when one lands in a frame), then selects those the canvas now shows. */
async function createCopies(session: Session, canvasId: string, nodes: Node[], edges: Edge[]): Promise<EngineResult | null> {
  const result = await createInFrames(session, canvasId, nodes, edges);
  const shown = new Set((viewOf(session, canvasId)?.nodes ?? []).map((n) => n.id));
  const copies = nodes.map((n) => n.id).filter((id) => shown.has(id));
  if (copies.length > 0) session.canvas.getState().selectNodes(copies);
  return result;
}

export type ZoomTier = 'far' | 'medium' | 'close';

/** A job being dragged off its group on node `nodeId`, and where the pointer is, in window coordinates. */
export interface JobDrag {
  nodeId: string;
  job: string;
  x: number;
  y: number;
}

/** Convert a raw zoom level to one of the three display density tiers. */
export function zoomToTier(zoom: number): ZoomTier {
  if (zoom < 0.4) return 'far';
  if (zoom <= 0.75) return 'medium';
  return 'close';
}

export interface CanvasStoreState {
  selectedNodeIds: Set<string>;
  selectedEdgeKeys: Set<string>; // edgeRefKey of each selected edge
  draftEdge: { from: EdgeEndpoint } | null;
  highlightedEdgeIds: string[];
  zoomTier: ZoomTier;
  /** Transient error surfaced by auto-layout; cleared on next successful run. */
  layoutError: string | null;
  /** Why the last zone or job write was refused (shown as "Not saved"); cleared by the next write that goes through. */
  writeError: string | null;
  /** The node a box being dragged would be merged into if dropped now; null when there is none. */
  jobDropTargetId: string | null;
  /** The job being dragged off its group; null when none is. */
  jobDrag: JobDrag | null;

  selectNodes(ids: string[]): void;
  selectEdge(edge: EdgeRef): void;
  clearSelection(): void;
  /** Takes `ids` off the node selection, as when those nodes are gone; the rest of the selection stays. */
  deselectNodes(ids: readonly string[]): void;
  startDraftEdge(from: EdgeEndpoint): void;
  completeDraftEdge(canvasId: string, to: EdgeEndpoint, fromOverride?: EdgeEndpoint): EngineResult;
  cancelDraftEdge(): void;
  deleteSelection(canvasId: string): EngineResult | null;
  copySelection(canvasId: string): void;
  cutSelection(canvasId: string): void;
  pasteFromClipboard(canvasId: string): Promise<EngineResult | null>;
  duplicateSelection(canvasId: string): Promise<EngineResult | null>;
  highlightEdges(edgeIds: string[]): void;
  clearHighlight(): void;
  setZoomTier(tier: ZoomTier): void;
  setLayoutError(error: string | null): void;
  setWriteError(error: string | null): void;
  setJobDropTarget(id: string | null): void;
  startJobDrag(drag: JobDrag): void;
  /** The pointer of the job drag going on is at `x`, `y`; with none going on, nothing happens. */
  moveJobDrag(x: number, y: number): void;
  endJobDrag(): void;
}

/** The selection, as one key that changes only when what is selected does: `n:<node id>` and `e:<edge key>`, sorted. */
export const selectionKeyOf = (s: Pick<CanvasStoreState, 'selectedNodeIds' | 'selectedEdgeKeys'>): string =>
  [...[...s.selectedNodeIds].map((id) => `n:${id}`), ...[...s.selectedEdgeKeys].map((key) => `e:${key}`)].sort().join('\n');

/** The selection, draft edge and highlights of one open project, and its canvas edit actions. */
export function createCanvasStore(session: Session): StoreApi<CanvasStoreState> {
  let watching = false;
  /**
   * Every project write goes through the file store, so any successful write clears a "Not saved"
   * pill. A refusal changes nothing there, so it never clears the pill it has just set. Subscribed on
   * first use: the file store isn't loaded yet when this module is.
   */
  function watchProjectWrites(): void {
    if (watching) return;
    watching = true;
    session.own(
      session.file.subscribe((state, prev) => {
        // `store` is declared below; this only runs after construction.
        if (state.project !== prev.project && store.getState().writeError !== null) {
          store.getState().setWriteError(null);
        }
      }),
    );
  }

  const store = createStore<CanvasStoreState>()((set, get) => ({
    selectedNodeIds: new Set(),
    selectedEdgeKeys: new Set(),
    draftEdge: null,
    highlightedEdgeIds: [],
    zoomTier: 'close' as ZoomTier,
    layoutError: null,
    writeError: null,
    jobDropTargetId: null,
    jobDrag: null,

    selectNodes(ids) {
      set({ selectedNodeIds: new Set(ids), selectedEdgeKeys: new Set() });
    },

    selectEdge(edge) {
      set({ selectedEdgeKeys: new Set([edgeRefKey(edge)]), selectedNodeIds: new Set() });
    },

    clearSelection() {
      set({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
    },

    deselectNodes(ids) {
      const { selectedNodeIds } = get();
      if (!ids.some((id) => selectedNodeIds.has(id))) return;
      set({ selectedNodeIds: new Set([...selectedNodeIds].filter((id) => !ids.includes(id))) });
    },

    startDraftEdge(from) {
      set({ draftEdge: { from } });
    },

    completeDraftEdge(canvasId, to, fromOverride) {
      const { draftEdge } = get();
      const fromEndpoint = fromOverride ?? draftEdge?.from ?? { node: '' };
      // Always clear draftEdge regardless of outcome
      set({ draftEdge: null });
      // Drawing picks no ports, so a second edge between the same nodes and jobs, even one already
      // joined by a ported edge, would be written under the first one, where nobody can see it.
      const key = edgeRefKey({ from: fromEndpoint, to });
      const unported = fromEndpoint.port === undefined && to.port === undefined;
      const joined = (viewOf(session, canvasId)?.edges ?? []).some((e) => edgeRefKey(e) === key
        || (unported && e.from.node === fromEndpoint.node && e.from.job === fromEndpoint.job && e.to.node === to.node && e.to.job === to.job));
      if (joined) {
        return { ok: false, error: { code: 'DUPLICATE_EDGE', from: fromEndpoint.node, to: to.node } };
      }
      return session.graph.getState().addEdge(canvasId, { from: fromEndpoint, to });
    },

    cancelDraftEdge() {
      set({ draftEdge: null });
    },

    deleteSelection(canvasId) {
      const { selectedNodeIds, selectedEdgeKeys } = get();
      const gs = session.graph.getState();
      const hs = session.history.getState();
      let firstFailure: EngineResult | null = null;
      // Looked up before anything is removed: an edge a removed node takes along is still tried, and reported.
      const selectedEdges = edgesByKey(session, canvasId, selectedEdgeKeys);

      // A first edit in a base subsystem creates its patch file before the batch, never inside it.
      const refused =
        selectedNodeIds.size + selectedEdges.length === 0
          ? null
          : ensureOwnPatch(session, canvasId, (ctx) => {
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

      const source = copySource(session, canvasId);
      if (!source) return;

      const payload = serializeSelection(source, copyable(session, canvasId, selectedNodeIds), canvasId);
      // With nothing copyable the clipboard is emptied, so a later paste never inserts an older copy.
      if (payload) session.clipboard.getState().setPayload(payload);
      else session.clipboard.getState().clear();
    },

    cutSelection(canvasId) {
      const { selectedNodeIds } = get();
      if (selectedNodeIds.size === 0) return;

      // Copy first, then delete only what was copied.
      get().copySelection(canvasId);
      const copied = session.clipboard.getState().payload?.nodes.length
        ? copyable(session, canvasId, selectedNodeIds)
        : new Set<string>();
      if (copied.size === 0) return;
      set({ selectedNodeIds: copied });
      get().deleteSelection(canvasId);
    },

    async pasteFromClipboard(canvasId) {
      const payload = session.clipboard.getState().payload;
      if (!payload) return null;

      const { nodes, edges } = deserializeForPaste(payload);
      return createCopies(session, canvasId, nodes, edges);
    },

    async duplicateSelection(canvasId) {
      const { selectedNodeIds } = get();
      if (selectedNodeIds.size === 0) return null;

      const source = copySource(session, canvasId);
      if (!source) return null;

      const payload = serializeSelection(source, copyable(session, canvasId, selectedNodeIds), canvasId);
      if (!payload) return null;

      const { nodes, edges } = deserializeForPaste(payload);
      return createCopies(session, canvasId, nodes, edges);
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

    setWriteError(error) {
      if (error !== null) watchProjectWrites();
      if (get().writeError !== error) set({ writeError: error });
    },

    setJobDropTarget(id) {
      if (get().jobDropTargetId !== id) set({ jobDropTargetId: id });
    },

    startJobDrag(drag) {
      set({ jobDrag: { ...drag } });
    },

    moveJobDrag(x, y) {
      const drag = get().jobDrag;
      if (drag && (drag.x !== x || drag.y !== y)) set({ jobDrag: { ...drag, x, y } });
    },

    endJobDrag() {
      if (get().jobDrag !== null) set({ jobDrag: null });
    },
  }));

  // The walk's record of the selection it made (session.view.walkSelection) holds only while that is the selection:
  // any other selection ends it, whether or not the details panel is there to see it. The same selection made again
  // (React Flow reporting it back) keeps it.
  store.subscribe((state, prev) => {
    const walked = session.view.walkSelection;
    if (walked === null) return;
    if (state.selectedNodeIds === prev.selectedNodeIds && state.selectedEdgeKeys === prev.selectedEdgeKeys) return;
    if (selectionKeyOf(state) !== walked) session.view.walkSelection = null;
  });
  return store;
}

export const useCanvasStore = sessionStore('canvas');
