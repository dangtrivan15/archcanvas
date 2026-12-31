import { createStore, type StoreApi } from 'zustand';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';
import { validateArchitecture, integrityFinding } from '@/core/validation';
import type { ValidationReport } from '@/core/validation';
import { reviewCleanup } from './postgresCleanup';
import { viewOf } from './combinedCanvas';
import { projectPath } from '@/core/projectFolder';

export type ValidationStatus = 'idle' | 'running' | 'done';

export interface ValidationStoreState {
  report: ValidationReport | null;
  cleanup?: ReturnType<typeof reviewCleanup>;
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
export function createValidationStore(session: Session): StoreApi<ValidationStoreState> {
  return createStore<ValidationStoreState>()((set) => ({
    report: null,
    status: 'idle',

    runValidation: (canvasId) => {
      set({ status: 'running' });

      const resolvedCanvasId = canvasId ?? session.navigation.getState().currentCanvasId;
      // An extending project is validated as the combined canvas it shows, not as its patch file.
      const canvas = viewOf(session, resolvedCanvasId);
      const registry = session.types.getState().registry;

      if (!canvas || !registry) {
        const report = emptyReport(resolvedCanvasId);
        set({ report, status: 'done', cleanup: undefined });
        return report;
      }

      const base = validateArchitecture(canvas, registry, { canvasId: resolvedCanvasId });
      // Project-level: the same finding the CLI reports, shown with whichever canvas is open.
      const integrity = session.types.getState().loadWarnings.map((w) =>
        integrityFinding('nodedef-copy-outdated', 'warning', w.message, {
          canvasId: resolvedCanvasId,
          file: projectPath(`nodedefs/${w.file}`),
        }),
      );
      const cleanup = reviewCleanup(session, resolvedCanvasId);
      if (cleanup) {
        for (const item of [...cleanup.pending, ...cleanup.skipped]) {
          const port = item.edge !== undefined;
          const where = item.job ? ` job '${item.job}'` : '';
          const message = port ? `Unknown port '${item.value}' on ${item.edge}.` : `Unknown argument '${item.field.slice(5)}' on '${item.node}'${where}.`;
          integrity.push(integrityFinding(port ? 'unknown-port' : 'invalid-arg', 'warning', message, {
            canvasId: resolvedCanvasId, file: item.file, nodeId: item.node, edgeKey: item.edge,
            suggestion: item.reason ? `Skipped ${item.file} — ${item.reason}` : undefined,
          }));
        }
      }
      const summary = { ...base.summary };
      for (const f of integrity) {
        summary[f.severity]++;
        summary.total++;
      }
      const report = { ...base, findings: [...base.findings, ...integrity], summary };
      set({ report, status: 'done', cleanup });
      return report;
    },

    clear: () => set({ report: null, status: 'idle', cleanup: undefined }),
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
export function subscribeValidationAutoRun(session: Session): () => void {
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

  const unsubFile = session.file.subscribe((state, prev) => {
    if (state.project !== prev.project || state.dirtyCanvases !== prev.dirtyCanvases) {
      scheduleRun();
    }
  });
  const unsubBase = session.base.subscribe((state, prev) => {
    if (state.version !== prev.version || state.status !== prev.status) scheduleRun();
  });
  const unsubRegistry = session.types.subscribe((state, prev) => {
    if (state.registry !== prev.registry || state.loadWarnings !== prev.loadWarnings) scheduleRun();
  });
  const unsubNav = session.navigation.subscribe((state, prev) => {
    if (state.currentCanvasId !== prev.currentCanvasId) {
      scheduleRun();
    }
  });

  let release: () => void = () => {};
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
    release();
  };
  state.activeUnsubscribe = stop;
  // On a disposed session own() runs stop before it returns, so release is not yet assigned.
  release = session.own(stop);
  return stop;
}
