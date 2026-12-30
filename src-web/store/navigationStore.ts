import { createStore, type StoreApi } from 'zustand';
import { viewOf } from './combinedCanvas';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Edge } from '@/types';

interface BreadcrumbEntry {
  canvasId: string;
  displayName: string;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface NavigationStoreState {
  currentCanvasId: string;
  breadcrumb: BreadcrumbEntry[];
  parentCanvasId: string | null;
  parentEdges: Edge[];
  savedViewports: Record<string, Viewport>;

  diveIn(refNodeId: string): void;
  goUp(): void;
  goToRoot(): void;
  /** Opens the canvas at the end of `path` (canvas ids below the root) with the breadcrumb a dive per id would leave. */
  openPath(path: string[]): void;
  goToBreadcrumb(index: number): void;
  navigateTo(canvasId: string): void;
  saveViewport(canvasId: string, viewport: Viewport): void;
  getSavedViewport(canvasId: string): Viewport | undefined;
}

/** What the breadcrumb, and every list that names canvases as it does, calls the root canvas. */
export const ROOT_DISPLAY_NAME = 'Root';

const ROOT_ENTRY: BreadcrumbEntry = {
  canvasId: ROOT_CANVAS_KEY,
  displayName: ROOT_DISPLAY_NAME,
};

/** Where one open project is looking: its canvas, the path down to it and the viewports it remembers. */
export function createNavigationStore(session: Session): StoreApi<NavigationStoreState> {
  /**
   * What every route to another canvas leaves behind: the undo history, highlighted edges and the
   * selection belong to the canvas left. A node of the same id on the canvas entered is another node.
   */
  function leaveCanvas(): void {
    session.history.getState().clear();
    session.canvas.getState().clearHighlight();
    session.canvas.getState().clearSelection();
  }

  return createStore<NavigationStoreState>()((set, get) => ({
    currentCanvasId: ROOT_CANVAS_KEY,
    breadcrumb: [ROOT_ENTRY],
    parentCanvasId: null,
    parentEdges: [],
    savedViewports: {},

    diveIn(refNodeId) {
      const { currentCanvasId } = get();
      const canvas = viewOf(session, currentCanvasId);
      if (!canvas) return;

      // Find the node with the given id
      const node = (canvas.nodes ?? []).find((n) => n.id === refNodeId);
      if (!node || !('ref' in node) || !node.ref) return;

      // Canvas map is keyed by node.id (the ref-node identity), not the ref filename
      const targetCanvasId = refNodeId;

      // A subsystem whose file isn't loaded still opens: the canvas area then says why.
      const displayName = viewOf(session, targetCanvasId)?.displayName ?? refNodeId;

      leaveCanvas();
      set((state) => ({
        currentCanvasId: targetCanvasId,
        breadcrumb: [
          ...state.breadcrumb,
          { canvasId: targetCanvasId, displayName },
        ],
        parentCanvasId: currentCanvasId,
        parentEdges: canvas.edges ?? [],
      }));
    },

    goUp() {
      const { breadcrumb } = get();
      if (breadcrumb.length <= 1) return; // already at root, no-op

      const newBreadcrumb = breadcrumb.slice(0, -1);
      const target = newBreadcrumb[newBreadcrumb.length - 1];
      leaveCanvas();

      // Restore parent context if still nested (depth >= 2)
      if (newBreadcrumb.length >= 2) {
        const parentEntry = newBreadcrumb[newBreadcrumb.length - 2];
        const parentCanvas = viewOf(session, parentEntry.canvasId);
        set({
          breadcrumb: newBreadcrumb,
          currentCanvasId: target.canvasId,
          parentCanvasId: parentEntry.canvasId,
          parentEdges: parentCanvas?.edges ?? [],
        });
      } else {
        set({ breadcrumb: newBreadcrumb, currentCanvasId: target.canvasId, parentCanvasId: null, parentEdges: [] });
      }
    },

    goToRoot() {
      leaveCanvas();
      set({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [ROOT_ENTRY], parentCanvasId: null, parentEdges: [] });
    },

    openPath(path) {
      leaveCanvas();
      let breadcrumb: BreadcrumbEntry[] = [ROOT_ENTRY];
      let parentId: string | null = null;
      let parentEdges: Edge[] = [];
      let currentId = ROOT_CANVAS_KEY;
      for (const id of path) {
        // Each level's edges are read from the canvas being left, as a dive reads them.
        parentEdges = viewOf(session, currentId)?.edges ?? [];
        parentId = currentId;
        currentId = id;
        breadcrumb = [...breadcrumb, { canvasId: id, displayName: viewOf(session, id)?.displayName ?? id }];
      }
      set({ currentCanvasId: currentId, breadcrumb, parentCanvasId: parentId, parentEdges });
    },

    goToBreadcrumb(index) {
      const { breadcrumb } = get();
      if (index < 0 || index >= breadcrumb.length) return;

      const newBreadcrumb = breadcrumb.slice(0, index + 1);
      const target = newBreadcrumb[index];
      leaveCanvas();

      // Restore parent context if target is nested (index >= 1)
      if (index >= 1) {
        const parentEntry = newBreadcrumb[index - 1];
        const parentCanvas = viewOf(session, parentEntry.canvasId);
        set({
          breadcrumb: newBreadcrumb,
          currentCanvasId: target.canvasId,
          parentCanvasId: parentEntry.canvasId,
          parentEdges: parentCanvas?.edges ?? [],
        });
      } else {
        set({ breadcrumb: newBreadcrumb, currentCanvasId: target.canvasId, parentCanvasId: null, parentEdges: [] });
      }
    },

    navigateTo(canvasId) {
      leaveCanvas();
      if (canvasId === ROOT_CANVAS_KEY) {
        set({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [ROOT_ENTRY], parentCanvasId: null, parentEdges: [] });
        return;
      }

      const displayName = viewOf(session, canvasId)?.displayName ?? canvasId;

      // Simplified breadcrumb: root + target (full path resolution not available yet)
      set({
        currentCanvasId: canvasId,
        breadcrumb: [
          ROOT_ENTRY,
          { canvasId, displayName },
        ],
        parentCanvasId: null,
        parentEdges: [],
      });
    },

    saveViewport(canvasId, viewport) {
      set((state) => ({
        savedViewports: { ...state.savedViewports, [canvasId]: viewport },
      }));
    },

    getSavedViewport(canvasId) {
      return get().savedViewports[canvasId];
    },
  }));
}

export const useNavigationStore = sessionStore('navigation');
