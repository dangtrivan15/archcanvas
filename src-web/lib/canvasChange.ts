import type { Session } from '@/session';
import type { Viewport } from '@/store/navigationStore';
import { viewportDuration } from '@/lib/motion';

/** Length of each viewport tween: the zoom away from the canvas being left, and the restore on arrival. */
export const NAV_TWEEN_MS = 300;

/** The tween length right now: 0 under reduced motion (rule R6), so the restore and the lock's wait are instant. */
export const navTweenMs = () => viewportDuration(NAV_TWEEN_MS);

/**
 * One canvas change at a time per session, shared by every route that changes canvas: a dive, a breadcrumb jump, a
 * walk step and a reveal. A change saves the view of the canvas it leaves, so a return there restores it; one started
 * while a tween is still moving the viewport would save a half-moved frame. So while a change holds the lock, a dive
 * or a breadcrumb jump is ignored, and a walk step or a reveal waits for it. Released by timers, not by xyflow's
 * promises: an interrupted tween never resolves its promise.
 */
interface Lock {
  /** Held from when a change saves the view it leaves until its arrival tween has run. */
  held: boolean;
  /** The change holding it has switched canvas: the navigation store already names the canvas it goes to. */
  switched: boolean;
  /** The latest walk step or reveal waiting for the lock. */
  waiting: (() => void) | null;
}

const locks = new WeakMap<Session, Lock>();

function lockOf(session: Session): Lock {
  let lock = locks.get(session);
  if (!lock) {
    lock = { held: false, switched: false, waiting: null };
    locks.set(session, lock);
  }
  return lock;
}

/**
 * Starts a canvas change: false, with nothing done, while another holds the lock. Otherwise takes the lock and saves
 * `viewport()`, the view on screen, for the canvas it is a view of (session.view.framedCanvasId). While a canvas's
 * arrival fit is still to run, the view on screen is not of it yet: nothing is saved, and the view saved for it
 * before stands, which is the one that fit would restore.
 */
export function startCanvasChange(session: Session, viewport: () => Viewport | undefined): boolean {
  const lock = lockOf(session);
  if (lock.held) return false;
  lock.held = true;
  lock.switched = false;
  const shown = session.view.framedCanvasId;
  const view = shown === null ? undefined : viewport();
  if (shown !== null && view) session.navigation.getState().saveViewport(shown, view);
  return true;
}

/**
 * The change holding the lock has switched canvas. The lock is released once its arrival tween (`tweenMs`) has run,
 * and the walk step or reveal waiting for it runs then.
 */
export function finishCanvasChange(session: Session, tweenMs: number): void {
  const lock = lockOf(session);
  lock.switched = true;
  setTimeout(() => {
    lock.held = false;
    lock.switched = false;
    const next = lock.waiting;
    lock.waiting = null;
    if (next && !session.disposed) next();
  }, tweenMs);
}

/**
 * Runs a walk step or a reveal in turn with the canvas changes. `move` gives the canvas change it needs as things
 * stand, or null when it stays on the canvas the navigation store names; a waiting one asks again when it runs.
 *
 * It runs at once unless a change holds the lock and has yet to switch canvas, or `move` names a change of its own,
 * or another already waits: then it waits for the lock in place of any waiting, so the latest runs. One that stays on
 * the canvas a change has already switched to runs at once: until that canvas is framed, its target is left for the
 * canvas's arrival fit. Its own change saves the view it leaves and holds the lock for an arrival tween, as a dive
 * does, but switches at once, with no zoom away.
 */
export function revealInTurn(session: Session, move: () => (() => void) | null, reveal: () => void): void {
  const lock = lockOf(session);
  // Only ever run with the lock free: at once when it is, or by the release that frees it.
  const run = () => {
    const switchCanvas = move();
    if (switchCanvas) {
      startCanvasChange(session, () => session.view.reactFlow?.getViewport());
      switchCanvas();
      finishCanvasChange(session, navTweenMs());
    }
    reveal();
  };
  if (lock.waiting === null && !lock.held) run();
  else if (lock.waiting === null && lock.switched && move() === null) reveal();
  else lock.waiting = run;
}
