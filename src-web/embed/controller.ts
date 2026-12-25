// The view half of contract v1 over one session: a host's files in, plain-data events out. React-free, so the
// component and a later message shell share it, and tests drive it with real sessions.
import { version } from '../../package.json';
import type { Session } from '@/session';
import { startSessionWatchers } from '@/session/watchers';
import { edgeRefKey } from '@/core/graph/engine';
import { MAIN_PATH, projectPath } from '@/core/projectFolder';
import { viewOf } from '@/store/combinedCanvas';
import { CONTRACT_VERSION, type ArchCanvasEvent, type ArchCanvasProps, type ErrorCode, type Mode, type ProjectFile } from './contract';
import { acceptFiles, createFilesSource, sameFiles, type HeldFiles } from './filesSource';

export type ControllerProps = Pick<ArchCanvasProps, 'contractVersion' | 'files' | 'mode' | 'baseline'>;

export interface ContractController {
  /**
   * Checks the contract version and the mode, starts the session, then opens `props.files`. Resolves once that
   * copy, and any copy handed while it loaded, has loaded. Once only; calls before it do nothing.
   */
  open(props: ControllerProps): Promise<void>;
  /** A host re-render. A `files` prop that differs from the last one is a new copy; a change to edit is refused again. */
  update(props: ControllerProps): void;
  /** A new copy of the host's files. */
  setFiles(files: readonly ProjectFile[]): void;
  /** Idempotent. Nothing still running applies, and no event is sent after it. The session stays the caller's. */
  dispose(): void;
}

const TYPES_FOLDER = projectPath('nodedefs/');
const NO_MAIN_TEXT = `The files have no ${MAIN_PATH}, so there is no project to show.`;
const LOAD_FAILED_TEXT = 'The project could not be opened.';

type Accepted = ReturnType<typeof acceptFiles>;

/** Whether any of the project's own type files was added, removed or changed between two copies. */
function typesChanged(before: HeldFiles | null, after: HeldFiles): boolean {
  const paths = new Set([...Object.keys(before ?? {}), ...Object.keys(after)].filter((p) => p.startsWith(TYPES_FOLDER)));
  return [...paths].some((path) => before?.[path] !== after[path]);
}

export function createContractController(
  session: Session,
  opts: { onEvent?: (event: ArchCanvasEvent) => void },
): ContractController {
  const { mem, source } = createFilesSource();
  let disposed = false;
  /** Set by `open`; null before it, and after a refused contract version. */
  let started: Promise<void> | null = null;
  let opened = false;
  let readySent = false;
  let mode: Mode | undefined;
  /** The last `files` prop, and what it was accepted as (null when refused): a new prop is judged against it. */
  let lastProp: { files: readonly ProjectFile[]; accepted: HeldFiles | null } | null = null;
  /** The newest copy accepted, which a new copy is compared with: on screen once the queue has run, unless its load failed. */
  let held: HeldFiles | null = null;
  /** The copy the session last loaded from. */
  let loaded: HeldFiles | null = null;
  /** The newest copy waiting for the load that is running; only it runs next. */
  let waiting: HeldFiles | null = null;
  let draining: Promise<void> | null = null;
  /** Ends each wait still running, so a dispose never leaves one waiting on a base that will not settle. */
  const pendingWaits = new Set<() => void>();

  const send = (event: ArchCanvasEvent) => {
    if (!disposed) opts.onEvent?.(event);
  };
  const fail = (code: ErrorCode, message: string, fatal = false) => send({ type: 'error', code, message, fatal });
  const accepting = () => started !== null && !disposed;

  function checkMode(next: Mode): void {
    const before = mode;
    mode = next;
    if (next !== 'view' && next !== before) {
      fail('mode-unsupported', `ArchCanvas shows projects in view mode only for now; '${next}' was asked for.`);
    }
  }

  /** A new copy from the host: refused, the same as the one held, without a project, or queued to load. */
  function take(accepted: Accepted): void {
    if (!accepted.ok) return fail('files-refused', accepted.message);
    if (sameFiles(held, accepted.files)) return;
    if (!Object.hasOwn(accepted.files, MAIN_PATH)) return fail('no-project', NO_MAIN_TEXT);
    held = waiting = accepted.files;
    draining ??= drain();
  }

  async function drain(): Promise<void> {
    try {
      await started;
      while (waiting && !disposed) {
        const next = waiting;
        waiting = null;
        // Handed back to the copy just loaded while it loaded: there is nothing new to show.
        if (!sameFiles(next, loaded)) await load(next);
      }
    } finally {
      draining = null;
    }
  }

  async function load(files: HeldFiles): Promise<void> {
    const before = loaded;
    loaded = files;
    mem.replaceAll(files);
    const file = session.file.getState();
    if (file.status === 'loaded') {
      // The same files reloaded, as disk sync reloads the root: types and placements are kept.
      const fs = file.fs!;
      await file.loadProject(fs);
      if (disposed) return;
      session.history.getState().clear();
      if (typesChanged(before, files)) await session.types.getState().reloadProjectLocal(fs);
    } else {
      await file.openProject(source);
    }
    if (disposed) return;
    // Navigation, selection and `ready` are judged on what will be shown, base canvases included.
    await baseSettled();
    if (disposed) return;
    const after = session.file.getState();
    if (after.status !== 'loaded') return fail('load-failed', after.error ?? LOAD_FAILED_TEXT);
    repairView();
    if (!readySent) {
      readySent = true;
      send({ type: 'ready', contractVersion: CONTRACT_VERSION, version });
    }
  }

  function baseSettled(): Promise<void> {
    return new Promise((resolve) => {
      if (session.base.getState().status !== 'loading') return resolve();
      const done = () => {
        stop();
        pendingWaits.delete(done);
        resolve();
      };
      const stop = session.base.subscribe((state) => {
        if (state.status !== 'loading') done();
      });
      pendingWaits.add(done);
    });
  }

  /** Keeps the level and the selection where the new copy still has them. */
  function repairView(): void {
    const nav = session.navigation.getState();
    if (!viewOf(session, nav.currentCanvasId)) {
      let deepest = nav.breadcrumb.length - 1;
      while (deepest >= 0 && !viewOf(session, nav.breadcrumb[deepest].canvasId)) deepest--;
      if (deepest >= 0) nav.goToBreadcrumb(deepest);
      else nav.goToRoot();
    }
    const shown = viewOf(session, session.navigation.getState().currentCanvasId);
    const nodes = new Set((shown?.nodes ?? []).map((n) => n.id));
    const edges = new Set((shown?.edges ?? []).map(edgeRefKey));
    const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
    const keptNodes = [...selectedNodeIds].filter((id) => nodes.has(id));
    const keptEdges = [...selectedEdgeKeys].filter((key) => edges.has(key));
    if (keptNodes.length !== selectedNodeIds.size || keptEdges.length !== selectedEdgeKeys.size) {
      session.canvas.setState({ selectedNodeIds: new Set(keptNodes), selectedEdgeKeys: new Set(keptEdges) });
    }
    const diff = session.diff.getState();
    if (diff.enabled) diff.recompute();
  }

  async function startSession(): Promise<void> {
    try {
      await session.types.getState().initialize();
    } catch (err) {
      console.error('[embed] Loading the built-in types failed:', err);
    }
    if (!disposed) startSessionWatchers(session);
  }

  return {
    async open(props) {
      if (opened || disposed) return;
      opened = true;
      if (props.contractVersion !== CONTRACT_VERSION) {
        const given = String(props.contractVersion as unknown);
        return fail('contract-version', `ArchCanvas speaks contract version ${CONTRACT_VERSION}; it was given ${given}.`, true);
      }
      checkMode(props.mode);
      started = startSession();
      const accepted = acceptFiles(props.files);
      lastProp = { files: props.files, accepted: accepted.ok ? accepted.files : null };
      take(accepted);
      const first = draining;
      await started;
      await first;
    },

    update(props) {
      if (!accepting() || !lastProp) return;
      checkMode(props.mode);
      if (props.files === lastProp.files) return;
      const accepted = acceptFiles(props.files);
      const previous = lastProp.accepted;
      lastProp = { files: props.files, accepted: accepted.ok ? accepted.files : null };
      if (accepted.ok && previous && sameFiles(previous, accepted.files)) return;
      take(accepted);
    },

    setFiles(files) {
      if (accepting()) take(acceptFiles(files));
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      waiting = null;
      for (const done of [...pendingWaits]) done();
    },
  };
}
