/**
 * Long-press and double-tap for touch pointers. A mouse gets `contextmenu` and `dblclick` from the
 * browser; a finger gets neither on every browser, so these detectors stand in for them. Mouse and
 * pen pointers are left alone.
 */

import { eventOrigin } from '@/guest/dom';

/** How long a finger is held still before it is a long-press. */
export const LONG_PRESS_MS = 500,
  /** How far a finger may drift and still be held still, or still tap the same spot twice. */
  MOVE_TOLERANCE_PX = 10,
  /** The most time from the end of one tap to the end of the next for the two to be a double-tap. */
  DOUBLE_TAP_MS = 300;

export interface TouchGestureHandlers {
  /** A finger held still on the element; the event is the finger's latest position. */
  onLongPress(e: PointerEvent): void;
  /** The second tap's release; both taps landed on the same thing (see `tapTarget`). */
  onDoubleTap(e: PointerEvent): void;
  /**
   * What a tap is on, for pairing two into a double-tap; compared with `===`. Without it, the
   * element the finger went down on.
   */
  tapTarget?(target: EventTarget | null): unknown;
}

interface Press {
  pointerId: number;
  x: number;
  y: number;
  target: unknown;
  latest: PointerEvent;
  timer: ReturnType<typeof setTimeout>;
}

interface Tap {
  x: number;
  y: number;
  target: unknown;
  endedAt: number;
}

const farApart = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y) > MOVE_TOLERANCE_PX;

/**
 * Detects long-presses and double-taps that start on `el`. Returns the function that detaches it.
 *
 * - A long-press is one finger held within 10 px for 500 ms. A second finger anywhere, a move
 *   past 10 px, a pointercancel or a release first cancels it. The mouse events and click its
 *   release makes are swallowed, up to the next pointer down or key press: they are not a tap.
 * - A double-tap is two taps within 10 px whose ends are at most 300 ms apart, on the same target
 *   (`tapTarget`, or else the element each finger went down on).
 * - A browser that sends `dblclick` for a double-tap: that dblclick arrives after the second
 *   release, once the fallback has run, and is swallowed (no pointer went down since). From the
 *   first such dblclick on, the browser's own is left to do the work and the fallback stays off.
 */
export function attachTouchGestures(el: HTMLElement, h: TouchGestureHandlers): () => void {
  const win = el.ownerDocument.defaultView ?? window;
  const fingersDown = new Set<number>();
  let press: Press | null = null;
  let lastTap: Tap | null = null;
  let lastPointerType = '';
  // The fallback double-tap ran and no pointer has gone down since: a dblclick now is for those taps.
  let fallbackRan = false;
  let browserSendsDblclick = false;
  let swallowRelease = false;

  const endPress = () => {
    if (!press) return;
    clearTimeout(press.timer);
    win.removeEventListener('pointermove', onMove, true);
    press = null;
  };

  const onDown = (e: PointerEvent) => {
    lastPointerType = e.pointerType;
    fallbackRan = false;
    swallowRelease = false;
    if (e.pointerType !== 'touch') {
      endPress();
      lastTap = null;
      return;
    }
    // The first finger of a touch: none other is down, whatever releases went unseen.
    if (e.isPrimary) fingersDown.clear();
    fingersDown.add(e.pointerId);
    endPress();
    if (fingersDown.size > 1 || !el.contains(eventOrigin(e) as Node)) {
      lastTap = null;
      return;
    }
    const started: Press = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      target: h.tapTarget ? h.tapTarget(eventOrigin(e)) : eventOrigin(e),
      latest: e,
      timer: setTimeout(() => {
        endPress();
        lastTap = null;
        swallowRelease = true;
        h.onLongPress(started.latest);
      }, LONG_PRESS_MS),
    };
    press = started;
    win.addEventListener('pointermove', onMove, true);
  };

  const onMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return;
    press.latest = e;
    if (farApart(press, { x: e.clientX, y: e.clientY })) {
      endPress();
      lastTap = null;
    }
  };

  const onUp = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    fingersDown.delete(e.pointerId);
    if (!press || e.pointerId !== press.pointerId) return;
    const tap: Tap = { x: press.x, y: press.y, target: press.target, endedAt: performance.now() };
    endPress();
    const first = lastTap;
    const second =
      !browserSendsDblclick &&
      first !== null &&
      tap.target === first.target &&
      tap.endedAt - first.endedAt <= DOUBLE_TAP_MS &&
      !farApart(first, tap);
    if (!second) {
      lastTap = tap;
      return;
    }
    lastTap = null;
    fallbackRan = true;
    h.onDoubleTap(e);
  };

  const onCancel = (e: PointerEvent) => {
    fingersDown.delete(e.pointerId);
    if (press?.pointerId !== e.pointerId) return;
    endPress();
    lastTap = null;
  };

  const onDblClick = (e: MouseEvent) => {
    if (lastPointerType !== 'touch' || !el.contains(eventOrigin(e) as Node)) return;
    browserSendsDblclick = true;
    if (!fallbackRan) return;
    fallbackRan = false;
    e.stopPropagation();
    e.preventDefault();
  };

  const onReleaseMouse = (e: MouseEvent) => {
    if (!swallowRelease) return;
    e.stopPropagation();
    e.preventDefault();
  };

  const onKeyDown = () => {
    swallowRelease = false;
  };

  // On the window, in the capture phase: before any handler on the page, and fingers anywhere count.
  const listeners: [string, (e: never) => void][] = [
    ['pointerdown', onDown],
    ['pointerup', onUp],
    ['pointercancel', onCancel],
    ['dblclick', onDblClick],
    ['mousedown', onReleaseMouse],
    ['mouseup', onReleaseMouse],
    ['click', onReleaseMouse],
    ['keydown', onKeyDown],
  ];
  for (const [type, fn] of listeners) win.addEventListener(type, fn as EventListener, true);
  return () => {
    endPress();
    for (const [type, fn] of listeners) win.removeEventListener(type, fn as EventListener, true);
  };
}
