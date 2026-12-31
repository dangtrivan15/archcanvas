import type { Session } from '@/session';
import type { Viewport } from '@/store/navigationStore';
import { viewOf } from '@/store/combinedCanvas';
import { unloadedRef } from '@/store/diskSyncRefs';
import { viewportDuration } from '@/lib/motion';

/** Length of each viewport tween: the zoom away from the canvas being left, and the restore on arrival. */
export const NAV_TWEEN_MS = 300;

/** The tween length right now: 0 under reduced motion (rule R6), so the restore and the lock's wait are instant. */
export const navTweenMs = () => viewportDuration(NAV_TWEEN_MS);

/**
 * One canvas change at a time per session, shared by every route that changes canvas: a dive, a breadcrumb jump, a
 * walk step, a reveal, and a plain move from a link or a list (goToCanvas: the status bar, the palette, an
 * unavailable canvas's way back). A change saves the view of the canvas it leaves, so a return there restores it; one
 * started while a tween is still moving the viewport would save a half-moved frame. So while a change holds the lock,
 * a dive or a breadcrumb jump is ignored, and a walk step, a reveal or a plain move waits for it. Released by timers,
 * not by xyflow's promises: an interrupted tween never resolves its promise.
 */
interface Lock {
  /** Held from when a change saves the view it leaves until its arrival tween has run. */
  held: boolean;
  /** The change holding it has switched canvas: the navigation store already names the canvas it goes to. */
  switched: boolean;
  /** The latest walk step, reveal or plain move waiting for the lock. */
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
 * before stands, which is the one that fit would restore. Nor while that fit waits for an extending project's base
 * (session.view.awaitingBase): no fit of the canvas has framed the view yet, and a view saved then would stand in for
 * the fit of the combined canvas on the way back. A pan made during that wait is not kept. A null `viewport` saves
 * nothing.
 */
export function startCanvasChange(session: Session, viewport: (() => Viewport | undefined) | null): boolean {
  const lock = lockOf(session);
  if (lock.held) return false;
  lock.held = true;
  lock.switched = false;
  const shown = session.view.awaitingBase ? null : session.view.framedCanvasId;
  const view = shown === null || viewport === null ? undefined : viewport();
  if (shown !== null && view) session.navigation.getState().saveViewport(shown, view);
  return true;
}

/**
 * The change holding the lock has switched canvas. The lock is released once its arrival tween (`tweenMs`) has run,
 * and the walk step, reveal or plain move waiting for it runs then.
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
 * Runs a walk step, a reveal or a plain move in turn with the canvas changes. `move` gives the canvas change it needs
 * as things stand, or null when it stays on the canvas the navigation store names; a waiting one asks again when it
 * runs.
 *
 * It runs at once when the lock is free. While a change holds it, it runs at once only if that change has switched
 * canvas and it needs no move of its own; otherwise it waits, in place of any already waiting, so the latest runs.
 * One that runs on a canvas not yet framed leaves its target for that canvas's arrival fit.
 *
 * A waiting one runs only if `wanted()` still holds once the lock is free: the walk it was chosen in, or the canvas or
 * node it names, may be gone by then. Its own change saves the view it leaves and holds the lock for an arrival
 * tween, as a dive does, but switches at once, with no zoom away. One that waited saves nothing: the canvas it leaves
 * was reached by the change it waited for, a tween ago at most, and the view there is that change's own, maybe still
 * moving, not one to come back to.
 */
export function revealInTurn(
  session: Session,
  move: () => (() => void) | null,
  reveal: () => void,
  wanted: () => boolean = () => true,
): void {
  const lock = lockOf(session);
  // Only ever run with the lock free: at once when it is, or by the release that frees it.
  const run = (waited: boolean) => {
    const switchCanvas = move();
    if (switchCanvas) {
      startCanvasChange(session, waited ? null : () => session.view.reactFlow?.getViewport());
      try {
        switchCanvas();
      } finally {
        finishCanvasChange(session, navTweenMs());
      }
    }
    reveal();
  };
  if (lock.waiting === null && !lock.held) run(false);
  else if (lock.waiting === null && lock.switched && move() === null) reveal();
  else
    lock.waiting = () => {
      if (wanted()) run(true);
    };
}

/**
 * Drops the walk step, reveal or move waiting for the lock, if any: it was asked for against a view that has been
 * replaced (the canvas shown is gone from a new copy, and the view has climbed off it).
 */
export function dropWaiting(session: Session): void {
  lockOf(session).waiting = null;
}

/**
 * A plain move to `canvasId` from a link or a list (the status bar, the palette, an unavailable canvas's way back), in
 * turn with the canvas changes as a reveal is: it saves the view it leaves and waits while another change holds the
 * lock. The canvas arrives as after any move, with the view saved for it or a fit. `go` makes the move (`navigateTo`
 * by default). On the canvas the navigation store already names, `go` runs with no lock and nothing saved: it changes
 * only the breadcrumb and the selection.
 *
 * One that waits is dropped if by then the project no longer names the canvas, as a canvas it shows or a ref node's:
 * new files took it away. A ref whose file can't be loaded still names it: the status bar's link goes there to say so.
 */
export function goToCanvas(
  session: Session,
  canvasId: string,
  go: () => void = () => session.navigation.getState().navigateTo(canvasId),
): void {
  let moved = false;
  const move = () => {
    if (canvasId === session.navigation.getState().currentCanvasId) return null;
    return () => {
      moved = true;
      go();
    };
  };
  const named = () => {
    const project = session.file.getState().project;
    return viewOf(session, canvasId) !== undefined || (!!project && unloadedRef(project, canvasId) !== undefined);
  };
  revealInTurn(
    session,
    move,
    () => {
      if (!moved) go();
    },
    named,
  );
}
