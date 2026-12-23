import { createStore, type StoreApi } from 'zustand';
import type { Session } from '@/session';
import { defaultSession, sessionStore } from '@/session/bridge';
import { validateArchitecture, integrityFinding } from '@/core/validation';
import type { ValidationReport } from '@/core/validation';
import { useFileStore } from './fileStore';
import { useNavigationStore } from './navigationStore';
import { useBaseStore } from './baseStore';
import { viewOf } from './combinedCanvas';
import { useRegistryStore } from './registryStore';
import { projectPath } from '@/core/projectFolder';

export type ValidationStatus = 'idle' | 'running' | 'done';

export interface ValidationStoreState {
  report: ValidationReport | null;
  status: ValidationStatus;
  runValidation: (canvasId?: string) => ValidationReport;
  clear: () => void;
}

function emptyReport(canvasId: string): ValidationReport {
  return {
    canvasId,
    findings: [],
    summary: { error: 0, critical: 0, warning: 0, info: 0, total: 0 },
    ranAt: Date.now(),
  };
}

/** The latest validation report of one open project. */
export function createValidationStore(_session: Session): StoreApi<ValidationStoreState> {
  return createStore<ValidationStoreState>()((set) => ({
    report: null,
    status: 'idle',

    runValidation: (canvasId) => {
      set({ status: 'running' });

      const resolvedCanvasId = canvasId ?? useNavigationStore.getState().currentCanvasId;
      // An extending project is validated as the combined canvas it shows, not as its patch file.
      const canvas = viewOf(resolvedCanvasId);
      const registry = useRegistryStore.getState().registry;

      if (!canvas || !registry) {
        const report = emptyReport(resolvedCanvasId);
        set({ report, status: 'done' });
        return report;
      }

      const base = validateArchitecture(canvas, registry, { canvasId: resolvedCanvasId });
      // Project-level: the same finding the CLI reports, shown with whichever canvas is open.
      const outdated = useRegistryStore.getState().loadWarnings.map((w) =>
        integrityFinding('nodedef-copy-outdated', 'warning', w.message, {
          canvasId: resolvedCanvasId,
          file: projectPath(`nodedefs/${w.file}`),
        }),
      );
      const summary = { ...base.summary };
      for (const f of outdated) {
        summary[f.severity]++;
        summary.total++;
      }
      const report = { ...base, findings: [...base.findings, ...outdated], summary };
      set({ report, status: 'done' });
      return report;
    },

    clear: () => set({ report: null, status: 'idle' }),
  }));
}

export const useValidationStore = sessionStore('validation');

// ---------------------------------------------------------------------------
// Debounced auto-run subscription
// ---------------------------------------------------------------------------

const AUTO_RUN_DEBOUNCE_MS = 400;

/** What one session's live auto-run subscription holds. */
interface AutoRun {
  debounceTimer: ReturnType<typeof setTimeout> | undefined;
  unsubscribed: boolean;
  activeUnsubscribe: (() => void) | undefined;
}

const autoRuns = new WeakMap<Session, AutoRun>();

/**
 * Subscribe to canvas-data mutations and active-scope changes, re-running
 * validation after a short debounce so the panel/badge stay current without
 * recomputing on every render. Guards against duplicate subscription: if a
 * subscription is already live, the existing unsubscribe is returned and no
 * second set of store listeners is registered. Returns an unsubscribe
 * function (itself idempotent — calling it more than once is a no-op).
 */
export function subscribeValidationAutoRun(session: Session = defaultSession()): () => void {
  let run = autoRuns.get(session);
  if (!run)
    autoRuns.set(
      session,
      (run = { debounceTimer: undefined, unsubscribed: false, activeUnsubscribe: undefined }),
    );
  if (run.activeUnsubscribe) return run.activeUnsubscribe;
  const state = run;
  state.unsubscribed = false;

  const scheduleRun = () => {
    if (state.debounceTimer !== undefined) clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = undefined;
      if (!state.unsubscribed) session.validation.getState().runValidation();
    }, AUTO_RUN_DEBOUNCE_MS);
  };

  const unsubFile = useFileStore.subscribe((state, prev) => {
    if (state.project !== prev.project || state.dirtyCanvases !== prev.dirtyCanvases) {
      scheduleRun();
    }
  });
  const unsubBase = useBaseStore.subscribe((state, prev) => {
    if (state.version !== prev.version || state.status !== prev.status) scheduleRun();
  });
  const unsubRegistry = useRegistryStore.subscribe((state, prev) => {
    if (state.registry !== prev.registry || state.loadWarnings !== prev.loadWarnings) scheduleRun();
  });
  const unsubNav = useNavigationStore.subscribe((state, prev) => {
    if (state.currentCanvasId !== prev.currentCanvasId) {
      scheduleRun();
    }
  });

  const stop = () => {
    if (state.unsubscribed) return;
    state.unsubscribed = true;
    if (state.debounceTimer !== undefined) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = undefined;
    }
    unsubFile();
    unsubBase();
    unsubRegistry();
    unsubNav();
    state.activeUnsubscribe = undefined;
  };
  state.activeUnsubscribe = stop;
  session.own(stop);
  return stop;
}

// Expose for E2E tests
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_validationStore__ =
    useValidationStore;
}
