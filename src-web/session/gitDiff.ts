import { createGitProvider } from '@/platform';
import { readGitBaseline } from '@/core/diff/gitBaseline';
import type { Session } from './session';

const ERROR_CLEAR_MS = 5000;

/** One pending error-clear timer per session, so disposing a session can cancel its own. */
const errorTimers = new WeakMap<Session, ReturnType<typeof setTimeout>>();
/** Sessions whose cleanup is already registered: it covers every later timer too. */
const cleanupOwned = new WeakSet<Session>();

/** Recompute whether the diff feature is available (a .git is exposed). */
export async function refreshDiffAvailability(session: Session): Promise<void> {
  // A handed baseline needs no git.
  if (session.diff.getState().handed) {
    session.diff.getState().setAvailable(true);
    return;
  }
  const { fs } = session.file.getState();
  if (!fs) {
    session.diff.getState().setAvailable(false);
    return;
  }
  let available = false;
  try {
    available = await createGitProvider(fs).isRepository();
  } catch {
    available = false;
  }
  // The project may have closed, or a baseline been handed, while git was being asked.
  if (session.disposed || session.diff.getState().handed) return;
  session.diff.getState().setAvailable(available);
}

export async function runGitDiff(session: Session, ref: string = 'HEAD'): Promise<boolean> {
  const { fs } = session.file.getState();

  if (!fs) {
    session.diff.setState({ error: 'No filesystem available — open a project first' });
    return false;
  }

  try {
    session.diff.setState({ loading: true, error: null });

    const git = createGitProvider(fs);
    if (!(await git.isRepository())) {
      if (session.disposed) return false;
      session.diff.setState({ loading: false, error: 'This project is not inside a git repository' });
      return false;
    }
    if (session.disposed) return false;

    const baseline = await readGitBaseline(ref, git, fs);
    if (session.disposed) return false;
    if (baseline.canvases.size === 0) {
      session.diff.setState({ loading: false, error: 'No baseline data found in git ref: ' + ref });
      return false;
    }

    session.diff.getState().computeFromCanvases(baseline.canvases, ref);
    return true;
  } catch (err) {
    if (session.disposed) return false;
    session.diff.setState({
      loading: false,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

function scheduleErrorClear(session: Session): void {
  if (!cleanupOwned.has(session)) {
    // First arm: tie the timer's lifetime to the session's.
    cleanupOwned.add(session);
    session.own(() => {
      const pending = errorTimers.get(session);
      if (pending !== undefined) clearTimeout(pending);
      errorTimers.delete(session);
    });
  }
  const previous = errorTimers.get(session);
  if (previous !== undefined) clearTimeout(previous);
  errorTimers.set(
    session,
    setTimeout(() => {
      errorTimers.delete(session);
      if (session.disposed) return;
      const { enabled, error } = session.diff.getState();
      if (!enabled && error) session.diff.setState({ error: null });
    }, ERROR_CLEAR_MS),
  );
}

export async function toggleDiffOverlay(session: Session): Promise<void> {
  const { available, enabled, handed } = session.diff.getState();
  if (!available) return; // UI hides the control; this is a defensive no-op

  if (enabled) {
    session.diff.getState().disable();
  } else if (handed) {
    session.diff.getState().computeFromCanvases(handed.canvases, 'baseline', handed.base);
  } else {
    const success = await runGitDiff(session, 'HEAD');
    if (!success && !session.disposed) scheduleErrorClear(session);
  }
}
