import { createStore, type StoreApi } from 'zustand';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';
import type { Canvas } from '@/types';
import type { CanvasDiff, DiffOptions, DiffStatus, ProjectDiff } from '@/core/diff/types';
import { diffProject } from '@/core/diff/engine';
import { diffSteps, type ChangeNote, type DiffStep } from '@/core/diff/steps';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { nestedCounts, type ChangeCounts } from '@/core/diff/nested';
import { parseCanvas } from '@/storage/yamlCodec';
import { toCombined, type BeforeBase } from './combinedCanvas';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface DiffFilter {
  showAdded: boolean;
  showRemoved: boolean;
  showModified: boolean;
}

/** The element the walk is on, by its React Flow id, on the canvas it is drawn on. */
export interface WalkFocus {
  canvasId: string;
  id: string;
}

/** A "before" copy of the project handed in as files, with the base it was vendored with, when it has one. */
export interface HandedBaseline {
  canvases: Map<string, Canvas>;
  base?: BeforeBase;
}

export interface DiffStoreState {
  /** Whether diff overlay is active */
  enabled: boolean;
  /** The base ref being compared (e.g. "HEAD", "main", or a manual label) */
  baseRef: string;
  /** Per-canvas diffs */
  canvasDiffs: Map<string, CanvasDiff>;
  /** Changes on each canvas and every canvas below it, nodes and edges together. */
  nestedCounts: Map<string, ChangeCounts>;
  /** The combined current canvases the diff was computed against; empty until computed. */
  currentCanvases: Map<string, Canvas>;
  /** Every change as a walk step, depth-first from the root. */
  steps: DiffStep[];
  /** The host's reasons for changes; survives `clear()` and `disable()`. */
  changeNotes: readonly ChangeNote[];
  /**
   * The removed element the walk is on, so its ghost can be marked: marked only while its canvas is shown, and
   * cleared whenever the walk starts over (new steps or new notes) and with the diff.
   */
  walkFocus: WalkFocus | null;
  /** Project-level diff summary */
  projectDiff: ProjectDiff | null;
  /** Filter which diff categories to show */
  filter: DiffFilter;
  /** Loading state */
  loading: boolean;
  /** Error message if diff computation failed */
  error: string | null;
  /** Base canvas data used for diffing (stored for tooltip lookups) */
  baseCanvases: Map<string, Canvas>;
  /**
   * This project's own files at the compared revision, before they are combined with the base.
   * Every recompute starts from it; `baseCanvases` holds what it shows.
   */
  baselineOwn: Map<string, Canvas>;
  /** The base the compared revision is combined with, when it is not the session's own (a handed baseline's). */
  beforeBase: BeforeBase | undefined;
  /** The baseline a host handed in. Compared with instead of git HEAD; survives `clear()`. */
  handed: HandedBaseline | null;
  /** Whether a git repo is available for diffing (i.e. .git is exposed) */
  available: boolean;

  // Actions
  toggle: () => void;
  enable: () => void;
  disable: () => void;
  setAvailable: (v: boolean) => void;
  setHanded: (b: HandedBaseline | null) => void;
  setChangeNotes: (notes: readonly ChangeNote[]) => void;
  setWalkFocus: (focus: WalkFocus | null) => void;
  setFilter: (filter: Partial<DiffFilter>) => void;
  /** Compute diff from raw YAML strings keyed by canvas ID */
  computeFromYaml: (baseYamls: Map<string, string>, ref?: string) => void;
  /** Compute diff from parsed Canvas objects */
  computeFromCanvases: (baseCanvases: Map<string, Canvas>, ref?: string, beforeBase?: BeforeBase) => void;
  /** Recompute the shown diff from the own baseline (the base or the project changed). */
  recompute: () => void;
  /** Clear all diff data */
  clear: () => void;

  // Selectors (getters)
  getCanvasDiff: (canvasId: string) => CanvasDiff | undefined;
  getNodeStatus: (canvasId: string, nodeId: string) => DiffStatus | undefined;
  getEdgeStatus: (
    canvasId: string,
    fromNode: string,
    toNode: string,
    fromPort?: string,
    toPort?: string,
  ) => DiffStatus | undefined;
  isVisible: (status: DiffStatus) => boolean;
}

const DEFAULT_FILTER: DiffFilter = {
  showAdded: true,
  showRemoved: true,
  showModified: true,
};

const DEFAULT_OPTIONS: DiffOptions = {
  includePosition: false,
};

/** The git-diff overlay state of one open project. */
export function createDiffStore(session: Session): StoreApi<DiffStoreState> {
  /**
   * The walk starts over or ends: a step's target still waiting on the view for an arrival fit goes with the step's
   * mark, or a fit armed later on its canvas would frame an element the list no longer has chosen. A reveal's stays.
   */
  function endWalkFocus(): void {
    if (session.view.focus?.walk) session.view.focus = null;
  }

  return createStore<DiffStoreState>()((set, get) => ({
    enabled: false,
    baseRef: 'HEAD',
    canvasDiffs: new Map(),
    nestedCounts: new Map(),
    currentCanvases: new Map(),
    steps: [],
    changeNotes: [],
    walkFocus: null,
    projectDiff: null,
    filter: { ...DEFAULT_FILTER },
    loading: false,
    error: null,
    baseCanvases: new Map(),
    baselineOwn: new Map(),
    beforeBase: undefined,
    handed: null,
    available: false,

    toggle: () => {
      const { enabled } = get();
      if (enabled) {
        get().disable();
      } else {
        get().enable();
      }
    },

    enable: () => {
      set({ enabled: true });
    },

    disable: () => {
      endWalkFocus();
      set({
        enabled: false,
        canvasDiffs: new Map(),
        nestedCounts: new Map(),
        currentCanvases: new Map(),
        steps: [],
        walkFocus: null,
        projectDiff: null,
        error: null,
        baseCanvases: new Map(),
        baselineOwn: new Map(),
        beforeBase: undefined,
      });
    },

    setAvailable: (v) => set({ available: v }),

    setHanded: (b) => set({ handed: b }),

    setChangeNotes: (notes) => {
      endWalkFocus();
      set({ changeNotes: notes, walkFocus: null });
    },

    setWalkFocus: (focus) => set({ walkFocus: focus }),

    setFilter: (partial) => {
      set({ filter: { ...get().filter, ...partial } });
    },

    computeFromYaml: (baseYamls, ref = 'HEAD') => {
      set({ loading: true, error: null });

      try {
        const baseCanvases = new Map<string, Canvas>();
        for (const [canvasId, yaml] of baseYamls) {
          try {
            const parsed = parseCanvas(yaml);
            baseCanvases.set(canvasId, parsed.data);
          } catch {
            // If a base YAML is malformed, treat it as empty canvas
            baseCanvases.set(canvasId, { nodes: [], edges: [], entities: [] });
          }
        }
        get().computeFromCanvases(baseCanvases, ref);
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    computeFromCanvases: (ownBaseline, ref = 'HEAD', beforeBase) => {
      set({ loading: true, error: null });

      try {
        // Gather current canvases from fileStore
        const project = session.file.getState().project;
        if (!project) {
          set({ loading: false, error: 'No project loaded' });
          return;
        }

        const currentOwn = new Map<string, Canvas>();
        for (const [id, loaded] of project.canvases) {
          currentOwn.set(id, loaded.data);
        }
        // An extending project is compared as what it shows: both revisions combined with
        // the base, so a base node is never marked for a patch entry that came or went.
        const current = toCombined(session, currentOwn);
        const baseCanvases = toCombined(session, ownBaseline, beforeBase);

        // Compute project-level diff
        const projectDiff = diffProject(baseCanvases, current, DEFAULT_OPTIONS);

        endWalkFocus();
        set({
          enabled: true,
          baseRef: ref,
          canvasDiffs: projectDiff.canvases,
          nestedCounts: nestedCounts(projectDiff, baseCanvases, current),
          currentCanvases: current,
          steps: diffSteps(projectDiff, baseCanvases, current, ROOT_CANVAS_KEY),
          walkFocus: null,
          projectDiff,
          baseCanvases,
          baselineOwn: ownBaseline,
          beforeBase,
          loading: false,
          error: null,
        });
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    recompute: () => {
      const { enabled, baselineOwn, baseRef, beforeBase } = get();
      // A handed baseline with no canvases is a real "before": everything shown is new.
      const nothingToCompare = baselineOwn.size === 0 && baseRef !== 'baseline';
      if (!enabled || nothingToCompare || !session.file.getState().project) return;
      get().computeFromCanvases(baselineOwn, baseRef, beforeBase);
    },

    clear: () => {
      endWalkFocus();
      set({
        enabled: false,
        canvasDiffs: new Map(),
        nestedCounts: new Map(),
        currentCanvases: new Map(),
        steps: [],
        walkFocus: null,
        projectDiff: null,
        error: null,
        baseCanvases: new Map(),
        baselineOwn: new Map(),
        beforeBase: undefined,
        baseRef: 'HEAD',
      });
    },

    getCanvasDiff: (canvasId) => {
      return get().canvasDiffs.get(canvasId);
    },

    getNodeStatus: (canvasId, nodeId) => {
      const diff = get().canvasDiffs.get(canvasId);
      return diff?.nodes.get(nodeId)?.status;
    },

    getEdgeStatus: (canvasId, fromNode, toNode, fromPort = '', toPort = '') => {
      const diff = get().canvasDiffs.get(canvasId);
      if (!diff) return undefined;
      const key = `${fromNode}:${fromPort}→${toNode}:${toPort}`;
      return diff.edges.get(key)?.status;
    },

    isVisible: (status) => {
      const { filter, enabled } = get();
      if (!enabled) return false;
      switch (status) {
        case 'added':
          return filter.showAdded;
        case 'removed':
          return filter.showRemoved;
        case 'modified':
          return filter.showModified;
        default:
          return false;
      }
    },
  }));
}

export const useDiffStore = sessionStore('diff');
