// The view half of contract v1 over one session: a host's files in, plain-data events out. React-free, so the
// component and a later message shell share it, and tests drive it with real sessions.
import { version } from '../../package.json';
import type { Session } from '@/session';
import { sendToCanvas } from '@/session/canvasCommands';
import { toggleDiffOverlay } from '@/session/gitDiff';
import { setHandedBaseline } from '@/session/handedBaseline';
import { startSessionWatchers } from '@/session/watchers';
import { edgeRefKey } from '@/core/graph/engine';
import { parseAddress } from '@/core/overlay/address';
import { projectIssues } from '@/core/overlay/projectIssues';
import { MAIN_PATH, PROJECT_FOLDER, projectPath } from '@/core/projectFolder';
import { revealCanvas, revealNode } from '@/lib/revealNode';
import { dropWaiting } from '@/lib/canvasChange';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySettings, type SettingsPort } from '@/settings/port';
import { createPinOpener } from '@/storage/pins/opener';
import { viewOf } from '@/store/combinedCanvas';
import { CONTRACT_VERSION, type ArchCanvasEvent, type ArchCanvasProps, type ChangeNote, type ErrorCode, type Mode, type ProjectFile, type Settings } from './contract';
import { canvasIdOfName, navigateEvent, selectionEvent } from './events';
import { createFilesSource, keptFiles, limitRefusal, sameFiles, type HeldFiles } from './filesSource';

export type ControllerProps = Pick<ArchCanvasProps, 'contractVersion' | 'files' | 'mode' | 'baseline' | 'changeNotes'>;

export interface ContractController {
  /**
   * Checks the contract version and the mode, starts the session, then opens `props.files`. Resolves once that
   * copy, and any copy handed while it loaded, has loaded. Once only; calls before it do nothing.
   */
  open(props: ControllerProps): Promise<void>;
  /**
   * A host re-render. A `files` or `baseline` prop that differs from the last one is new; a change to edit is
   * refused again.
   */
  update(props: ControllerProps): void;
  /** A new copy of the host's files. */
  setFiles(files: readonly ProjectFile[]): void;
  /** Shows the address's canvas, and selects and frames its node. False before `ready`, or when it doesn't resolve. */
  reveal(address: string): boolean;
  /** Fits the canvas shown into view. Nothing before `ready`. */
  fitView(): void;
  /** Hands a link the workbench opens to the host. */
  openExternal(url: string): void;
  /** A settings port holding `seed`, which sends the host every setting as each write leaves them. */
  settingsPort(seed?: Settings): SettingsPort;
  /**
   * Idempotent. The controller applies and sends nothing after it. Work already handed to the session (an open,
   * a load, a baseline's hand-over) finishes on the session, which stays the caller's to dispose.
   */
  dispose(): void;
}

const TYPES_FOLDER = projectPath('nodedefs/');
const NO_MAIN_TEXT = `The files have no ${MAIN_PATH}, so there is no project to show.`;
const LOAD_FAILED_TEXT = 'The project could not be opened.';
const NO_NETWORK: typeof fetch = () => Promise.reject(new Error('no network'));

type StateEvent = Extract<ArchCanvasEvent, { type: 'navigate' | 'selection' | 'issues' }>;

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
  /** The last `files` prop and the files it keeps: a new prop is a new copy only when those differ, whatever the limits said. */
  let lastProp: { files: readonly ProjectFile[]; kept: HeldFiles } | null = null;
  /** The newest copy accepted, which a new copy is compared with: on screen once the queue has run, unless its load failed. */
  let held: HeldFiles | null = null;
  /** The copy the session last loaded from. */
  let loaded: HeldFiles | null = null;
  /** The last copy handed, when it was turned away with an error: handed again, it sends nothing. */
  let turnedAway: HeldFiles | null = null;
  /** The newest copy waiting for the load that is running; only it runs next. */
  let waiting: HeldFiles | null = null;
  let draining: Promise<void> | null = null;
  /** Ends each wait still running, so a dispose never leaves one waiting on a base that will not settle. */
  const pendingWaits = new Set<() => void>();
  /** The last `baseline` prop and the files it keeps (null for none), judged as `lastProp` is. */
  let lastBaseline: { files: readonly ProjectFile[] | undefined; kept: HeldFiles | null } | null = null;
  /** The baseline handed to the session's diff; null for none. */
  let baseline: HeldFiles | null = null;
  /** The overlay is to come on once a project is shown: a baseline came where there was none, or an open turned it off. */
  let overlayWanted = false;
  /** The newest baseline's hand-over to the session, and how many there have been. */
  let handing: Promise<void> = Promise.resolve();
  let handOvers = 0;
  /** Bumped by each issues run: only the newest run's result is sent. */
  let issuesRun = 0;
  /** The JSON of the last state event of each type sent: each is sent once per change. */
  const lastSent = new Map<StateEvent['type'], string>();
  const stops: (() => void)[] = [];

  const send = (event: ArchCanvasEvent) => {
    if (!disposed) opts.onEvent?.(event);
  };
  const sendChanged = (event: StateEvent) => {
    const json = JSON.stringify(event);
    if (lastSent.get(event.type) === json) return;
    lastSent.set(event.type, json);
    send(event);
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

  /** A new copy from the host: the same as the one held, over the limits, without a project, or queued to load. */
  function take(files: HeldFiles): void {
    turnedAway = null;
    if (sameFiles(held, files)) return;
    const overLimits = limitRefusal(files);
    if (overLimits !== null) return turnAway(files, 'files-refused', overLimits);
    if (!Object.hasOwn(files, MAIN_PATH)) return turnAway(files, 'no-project', NO_MAIN_TEXT);
    held = waiting = files;
    draining ??= drain();
  }

  function turnAway(files: HeldFiles, code: 'files-refused' | 'no-project', message: string): void {
    turnedAway = files;
    fail(code, message);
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
      // An open turns the overlay off: one that was on comes back with the copy.
      if (session.diff.getState().enabled) overlayWanted = true;
      await file.openProject(source);
    }
    if (disposed) return;
    // Navigation, selection and `ready` are judged on what will be shown, base canvases included.
    await baseSettled();
    if (disposed) return;
    const after = session.file.getState();
    if (after.status !== 'loaded') {
      fail('load-failed', after.error ?? LOAD_FAILED_TEXT);
      // `issues` is about the newest copy accepted, loaded or not: here, the one error that copy gives.
      if (readySent) void sendIssues(files);
      return;
    }
    repairView();
    // With a baseline, `ready` finds the overlay on and comparing with the newest one.
    await baselineSettled();
    if (disposed) return;
    await turnOverlayOn();
    if (disposed) return;
    if (!readySent) {
      readySent = true;
      send({ type: 'ready', contractVersion: CONTRACT_VERSION, version });
    }
    sendView();
    void sendIssues(files);
  }

  /** The level and the selection, each when it changed since it was last sent. Nothing before `ready`. */
  function sendView(): void {
    if (!readySent) return;
    sendChanged(navigateEvent(session));
    sendChanged(selectionEvent(session));
  }

  /**
   * The findings `archcanvas validate --json` prints for `files`, the copy the session just loaded or failed to,
   * sent when they changed. A code or decision path outside `archcanvas/` is not checked for existence: the box
   * holds only that folder, so it could never tell.
   */
  async function sendIssues(files: HeldFiles): Promise<void> {
    const run = ++issuesRun;
    // A folder of the run's own: a copy handed while it runs replaces `mem`, never these files.
    const fresh = new InMemoryFileSystem('project');
    fresh.replaceAll(files);
    const opener = createPinOpener(fresh, { fetch: NO_NETWORK, tokenFor: async () => undefined, mayDownload: false });
    try {
      const { findings, summary } = await projectIssues(fresh, opener, { existsUnder: PROJECT_FOLDER });
      // Dropped once a newer copy's run has started: these findings are no longer what is shown.
      if (run === issuesRun) sendChanged({ type: 'issues', findings, summary });
    } catch (err) {
      console.error('[embed] Checking the project failed:', err);
    }
  }

  /** A `baseline` prop. New only when it differs from the last one (D4); then compared with the one handed. */
  function takeBaseline(files: readonly ProjectFile[] | undefined): void {
    if (lastBaseline && files === lastBaseline.files) return;
    const kept = files === undefined ? null : keptFiles(files);
    const previous = lastBaseline;
    lastBaseline = { files, kept };
    if ((previous && sameFiles(previous.kept, kept)) || sameFiles(baseline, kept)) return;
    const refusal = kept && limitRefusal(kept);
    if (refusal) return fail('files-refused', refusal);
    overlayWanted = kept !== null && (overlayWanted || baseline === null);
    baseline = kept;
    const mine = ++handOvers;
    handing = setHandedBaseline(session, kept)
      .then(({ baseFailed }) => {
        if (disposed || mine !== handOvers) return;
        if (baseFailed !== undefined) fail('load-failed', `The baseline's base: ${baseFailed}`);
        return turnOverlayOn();
      })
      // Every load waits on `handing`: one that rejected would stop them all.
      .catch((err: unknown) => console.error('[embed] Handing over the baseline failed:', err));
  }

  /** The notes last handed to the diff store. */
  let notes: readonly ChangeNote[] = [];

  /** Hands the walk's notes over when they differ by content from the last ones; a new array with equal content is not new. */
  function takeNotes(next: readonly ChangeNote[] | undefined): void {
    const given = next ?? [];
    if (given.length === notes.length && given.every((n, i) => n.address === notes[i]!.address && n.why === notes[i]!.why)) return;
    notes = given;
    session.diff.getState().setChangeNotes(given);
  }

  /** Resolves once the newest baseline handed has reached the session's diff. */
  async function baselineSettled(): Promise<void> {
    for (let seen = handing; ; seen = handing) {
      await seen;
      if (seen === handing || disposed) return;
    }
  }

  /** Turns the overlay on when a baseline asked for it and a project is shown. */
  async function turnOverlayOn(): Promise<void> {
    if (!overlayWanted || session.file.getState().status !== 'loaded') return;
    overlayWanted = false;
    if (!session.diff.getState().enabled) await toggleDiffOverlay(session);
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
      // The canvas shown is gone from the new copy: the climb off it can't wait for a canvas change in flight, and it
      // saves no view for a canvas that no longer exists. A step or reveal waiting for that change was asked for
      // against a view the climb replaces, so it would undo the climb: it is dropped.
      dropWaiting(session);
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
      stops.push(session.navigation.subscribe(sendView), session.canvas.subscribe(sendView));
      started = startSession();
      takeBaseline(props.baseline);
      takeNotes(props.changeNotes);
      const kept = keptFiles(props.files);
      lastProp = { files: props.files, kept };
      take(kept);
      const first = draining;
      await started;
      await first;
    },

    update(props) {
      if (!accepting() || !lastProp) return;
      checkMode(props.mode);
      takeBaseline(props.baseline);
      takeNotes(props.changeNotes);
      if (props.files === lastProp.files) return;
      const kept = keptFiles(props.files);
      const previous = lastProp.kept;
      lastProp = { files: props.files, kept };
      if (!sameFiles(previous, kept)) take(kept);
    },

    setFiles(files) {
      if (!accepting()) return;
      const kept = keptFiles(files);
      // Turned away when last handed: the host has had its error for these files.
      if (!sameFiles(turnedAway, kept)) take(kept);
    },

    reveal(address) {
      if (!readySent || disposed) return false;
      const parsed = parseAddress(address);
      const canvasId = parsed ? canvasIdOfName(session, parsed.canvas) : undefined;
      // A ref node names its canvas even when the file is missing; nothing is shown there.
      const shown = canvasId === undefined ? undefined : viewOf(session, canvasId);
      if (!parsed || canvasId === undefined || !shown) return false;
      const { node } = parsed;
      if (node !== undefined) {
        if (!shown.nodes?.some((n) => n.id === node)) return false;
        revealNode(session, canvasId, node);
        return true;
      }
      revealCanvas(session, canvasId);
      return true;
    },

    fitView() {
      if (readySent && !disposed) sendToCanvas(session, { type: 'fit-view' });
    },

    openExternal(url) {
      send({ type: 'openExternal', url });
    },

    settingsPort(seed) {
      return memorySettings(seed, (next) => send({ type: 'settings', settings: next }));
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      waiting = null;
      for (const stop of stops.splice(0)) stop();
      for (const done of [...pendingWaits]) done();
    },
  };
}
