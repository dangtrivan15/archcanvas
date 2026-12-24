import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOUBLE_TAP_MS, LONG_PRESS_MS, MOVE_TOLERANCE_PX, attachTouchGestures } from '@/lib/touchGestures';

/** A pointer event as a finger (or, with `type`, a mouse) makes it, dispatched on `target`. */
function pointer(
  target: Element,
  kind: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  x: number,
  y: number,
  { id = 1, type = 'touch', primary = id === 1 }: { id?: number; type?: string; primary?: boolean } = {},
): void {
  target.dispatchEvent(
    new PointerEvent(kind, { bubbles: true, cancelable: true, pointerId: id, pointerType: type, isPrimary: primary, clientX: x, clientY: y }),
  );
}

/** A finger down and up again at one point after `holdMs`. */
function tap(target: Element, x: number, y: number, holdMs = 50, opts?: { id?: number; type?: string }): void {
  pointer(target, 'pointerdown', x, y, opts);
  vi.advanceTimersByTime(holdMs);
  pointer(target, 'pointerup', x, y, opts);
}

const mouseEvent = (target: Element, type: 'click' | 'dblclick' | 'mousedown' | 'mouseup') =>
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: type === 'dblclick' ? 2 : 1 }));

let root: HTMLElement;
let a: HTMLElement;
let b: HTMLElement;
let outside: HTMLElement;
let onLongPress: ReturnType<typeof vi.fn<(e: PointerEvent) => void>>;
let onDoubleTap: ReturnType<typeof vi.fn<(e: PointerEvent) => void>>;
let detach: () => void;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  document.body.innerHTML = '<div id="root"><div id="a"></div><div id="b"></div></div><div id="outside"></div>';
  root = document.getElementById('root')!;
  a = document.getElementById('a')!;
  b = document.getElementById('b')!;
  outside = document.getElementById('outside')!;
  onLongPress = vi.fn<(e: PointerEvent) => void>();
  onDoubleTap = vi.fn<(e: PointerEvent) => void>();
  detach = attachTouchGestures(root, { onLongPress, onDoubleTap });
});

afterEach(() => {
  detach();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('the thresholds', () => {
  it('are the ones the touch rules give', () => {
    expect([LONG_PRESS_MS, MOVE_TOLERANCE_PX, DOUBLE_TAP_MS]).toEqual([500, 10, 300]);
  });
});

describe('long-press', () => {
  it('fires once, at 500 ms, with where the finger is', () => {
    pointer(a, 'pointerdown', 100, 100);
    pointer(a, 'pointermove', 104, 103);
    vi.advanceTimersByTime(499);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledTimes(1);
    const e = onLongPress.mock.calls[0][0];
    expect([e.clientX, e.clientY]).toEqual([104, 103]);
    vi.advanceTimersByTime(2000);
    pointer(a, 'pointerup', 104, 103);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('is cancelled by a pointerup before 500 ms', () => {
    pointer(a, 'pointerdown', 100, 100);
    vi.advanceTimersByTime(499);
    pointer(a, 'pointerup', 100, 100);
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('survives a move of 10 px and is cancelled by one of 11 px', () => {
    pointer(a, 'pointerdown', 100, 100);
    pointer(a, 'pointermove', 110, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
    pointer(a, 'pointerup', 110, 100);

    pointer(a, 'pointerdown', 100, 100);
    pointer(a, 'pointermove', 100, 111);
    // Back within reach: a press once dragged stays cancelled.
    pointer(a, 'pointermove', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('is cancelled by a second finger, on the canvas or anywhere else', () => {
    pointer(a, 'pointerdown', 100, 100);
    pointer(b, 'pointerdown', 300, 300, { id: 2 });
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    pointer(b, 'pointerup', 300, 300, { id: 2 });
    pointer(a, 'pointerup', 100, 100);

    pointer(a, 'pointerdown', 100, 100);
    pointer(outside, 'pointerdown', 300, 300, { id: 3 });
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('is cancelled by a pointercancel (the browser took the touch)', () => {
    pointer(a, 'pointerdown', 100, 100);
    pointer(a, 'pointercancel', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('does not start for a mouse or a pen, nor for a finger outside the element', () => {
    pointer(a, 'pointerdown', 100, 100, { type: 'mouse' });
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    pointer(a, 'pointerup', 100, 100, { type: 'mouse' });
    pointer(a, 'pointerdown', 100, 100, { type: 'pen' });
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    pointer(a, 'pointerup', 100, 100, { type: 'pen' });
    pointer(outside, 'pointerdown', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('works again for the next finger after one is lifted unseen', () => {
    // A touch whose pointerup never arrived (the window lost it) must not make every later touch a second finger.
    pointer(a, 'pointerdown', 100, 100, { id: 5, primary: true });
    // A primary pointer is the first finger down: no other touch is down any more.
    pointer(a, 'pointerdown', 100, 100, { id: 6, primary: true });
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("swallows the mouse events and click the long-press's release makes, and nothing after the next touch", () => {
    const seen = vi.fn();
    for (const type of ['mousedown', 'mouseup', 'click'] as const) document.addEventListener(type, seen);
    pointer(a, 'pointerdown', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    pointer(a, 'pointerup', 100, 100);
    for (const type of ['mousedown', 'mouseup', 'click'] as const) mouseEvent(a, type);
    expect(seen).not.toHaveBeenCalled();

    tap(a, 100, 100);
    for (const type of ['mousedown', 'mouseup', 'click'] as const) mouseEvent(a, type);
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it('lets a keyboard click through after a long-press', () => {
    const seen = vi.fn();
    document.addEventListener('click', seen);
    pointer(a, 'pointerdown', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    pointer(a, 'pointerup', 100, 100);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    mouseEvent(a, 'click');
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('is not a tap: a long-press then a tap make no double-tap', () => {
    pointer(a, 'pointerdown', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    pointer(a, 'pointerup', 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });
});

describe('double-tap', () => {
  it('fires once for two taps within 300 ms and 10 px on the same element, with the second release', () => {
    tap(a, 100, 100);
    vi.advanceTimersByTime(DOUBLE_TAP_MS - 50);
    pointer(a, 'pointerdown', 110, 100);
    // The second tap ends exactly 300 ms after the first.
    vi.advanceTimersByTime(50);
    pointer(a, 'pointerup', 110, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    const e = onDoubleTap.mock.calls[0][0];
    expect([e.type, e.target, e.clientX]).toEqual(['pointerup', a, 110]);
  });

  it('does not fire when the second tap ends more than 300 ms after the first', () => {
    tap(a, 100, 100);
    vi.advanceTimersByTime(DOUBLE_TAP_MS - 50);
    tap(a, 100, 100, 51);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('does not fire when the taps are more than 10 px apart', () => {
    tap(a, 100, 100);
    tap(a, 108, 108);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('does not fire when the second tap lands on another element', () => {
    tap(a, 100, 100);
    tap(b, 100, 100);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('does not fire for a mouse or a pen', () => {
    tap(a, 100, 100, 50, { type: 'mouse' });
    tap(a, 100, 100, 50, { type: 'mouse' });
    tap(a, 100, 100, 50, { type: 'pen' });
    tap(a, 100, 100, 50, { type: 'pen' });
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('does not count a drag, a pinch or a click in between as a tap', () => {
    tap(a, 100, 100);
    pointer(a, 'pointerdown', 100, 100);
    pointer(a, 'pointermove', 140, 100);
    pointer(a, 'pointerup', 140, 100);
    tap(a, 100, 100);
    tap(a, 140, 100);
    tap(a, 100, 100, 50, { type: 'mouse' });
    tap(a, 140, 100);
    pointer(a, 'pointerdown', 140, 100);
    pointer(a, 'pointerdown', 200, 100, { id: 2 });
    pointer(a, 'pointerup', 200, 100, { id: 2 });
    pointer(a, 'pointerup', 140, 100);
    tap(a, 140, 100);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('fires once for three taps: the third starts a new pair', () => {
    tap(a, 100, 100);
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    tap(a, 100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(2);
  });
});

describe('double-tap, pairing by what a tap is on', () => {
  // Two parts of one node (its icon, then its name), and another node.
  let icon: HTMLElement;
  let label: HTMLElement;
  let other: HTMLElement;
  beforeEach(() => {
    detach();
    root.innerHTML =
      '<div class="node" data-id="n1"><span id="icon"></span><span id="label"></span></div>' +
      '<div class="node" data-id="n2"><span id="other"></span></div>';
    [icon, label, other] = ['icon', 'label', 'other'].map((id) => document.getElementById(id)!);
    detach = attachTouchGestures(root, {
      onLongPress,
      onDoubleTap,
      tapTarget: (target) => (target as Element).closest('.node')?.getAttribute('data-id') ?? target,
    });
  });

  it('pairs two taps on different parts of one node', () => {
    tap(icon, 100, 100);
    tap(label, 106, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    expect(onDoubleTap.mock.calls[0][0].target).toBe(label);
  });

  it('never pairs taps on different nodes', () => {
    tap(label, 100, 100);
    tap(other, 104, 100);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it('still asks for 300 ms and 10 px', () => {
    tap(icon, 100, 100);
    tap(label, 111, 100);
    tap(icon, 100, 100);
    vi.advanceTimersByTime(DOUBLE_TAP_MS);
    tap(label, 100, 100);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });
});

describe('with the browser’s own dblclick', () => {
  /** What the canvas's double-click handlers would see: dblclicks that reach the document. */
  let handled: ReturnType<typeof vi.fn<(e: MouseEvent) => void>>;
  beforeEach(() => {
    handled = vi.fn<(e: MouseEvent) => void>();
    document.addEventListener('dblclick', handled);
  });

  /** A double-tap as a browser that sends dblclick for one delivers it: taps, then the dblclick. */
  const nativeDoubleTap = (target: Element) => {
    tap(target, 100, 100);
    tap(target, 100, 100);
    mouseEvent(target, 'dblclick');
  };

  it('runs the handler once when a dblclick follows the fallback within 300 ms', () => {
    // The fallback runs at the second release, before the browser's dblclick can arrive; that one is swallowed.
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(DOUBLE_TAP_MS - 1);
    mouseEvent(a, 'dblclick');
    expect(handled).not.toHaveBeenCalled();
  });

  it('turns the fallback off once a dblclick for a touch has been seen', () => {
    nativeDoubleTap(a);
    vi.advanceTimersByTime(1000);
    nativeDoubleTap(a);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    expect(handled).toHaveBeenCalledTimes(1);
    // A browser that then sends none: the double-tap is left to it.
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
  });

  it('turns the fallback off for a dblclick that comes without one', () => {
    tap(a, 100, 100);
    vi.advanceTimersByTime(DOUBLE_TAP_MS + 50);
    tap(a, 100, 100);
    mouseEvent(a, 'dblclick');
    expect(handled).toHaveBeenCalledTimes(1);
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });

  it("leaves a mouse's dblclick alone, and the fallback on", () => {
    tap(a, 100, 100, 50, { type: 'mouse' });
    tap(a, 100, 100, 50, { type: 'mouse' });
    mouseEvent(a, 'dblclick');
    expect(handled).toHaveBeenCalledTimes(1);
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
  });

  it('leaves a dblclick from a later gesture alone', () => {
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    tap(b, 100, 100);
    mouseEvent(b, 'dblclick');
    expect(handled).toHaveBeenCalledTimes(1);
  });
});

describe('detach', () => {
  it('stops both detectors, a long-press already counting included', () => {
    pointer(a, 'pointerdown', 100, 100);
    detach();
    vi.advanceTimersByTime(LONG_PRESS_MS * 2);
    pointer(a, 'pointerup', 100, 100);
    tap(a, 100, 100);
    tap(a, 100, 100);
    expect(onLongPress).not.toHaveBeenCalled();
    expect(onDoubleTap).not.toHaveBeenCalled();
  });
});

describe('inside a shadow root', () => {
  // happy-dom doesn't retarget `event.target` across a shadow root (design section 8). A listener on the window sees
  // such an event as a browser shows it: `target` is the shadow host, and `composedPath()` starts at the element the
  // finger is on. So: dispatch at the host, and give the event that path.
  let host: HTMLElement;
  let shadowEl: HTMLElement;
  let inner: HTMLElement;
  let inShadow: () => void;
  let tapTarget: ReturnType<typeof vi.fn<(t: EventTarget | null) => unknown>>;

  const fromInside = (event: Event) => {
    const shadow = host.shadowRoot!;
    const path = [inner, shadowEl, shadow, host, document.body, document.documentElement, document, window];
    Object.defineProperty(event, 'composedPath', { value: () => path });
    host.dispatchEvent(event);
  };
  const shadowPointer = (kind: 'pointerdown' | 'pointerup', x: number, y: number) =>
    fromInside(
      new PointerEvent(kind, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }),
    );
  const shadowTap = (x: number, y: number) => {
    shadowPointer('pointerdown', x, y);
    vi.advanceTimersByTime(50);
    shadowPointer('pointerup', x, y);
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadowEl = document.createElement('div');
    inner = document.createElement('span');
    shadowEl.appendChild(inner);
    shadow.appendChild(shadowEl);
    tapTarget = vi.fn((t) => t);
    inShadow = attachTouchGestures(shadowEl, { onLongPress, onDoubleTap, tapTarget });
  });
  afterEach(() => inShadow());

  it('fires a long-press for a finger held on an element inside it', () => {
    shadowPointer('pointerdown', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('still ignores a finger on the page outside it', () => {
    pointer(outside, 'pointerdown', 100, 100);
    vi.advanceTimersByTime(LONG_PRESS_MS);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('fires a double-tap for two taps inside it, naming the inner element as what was tapped', () => {
    shadowTap(100, 100);
    shadowTap(100, 100);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    expect(tapTarget).toHaveBeenCalledWith(inner);
    expect(tapTarget).not.toHaveBeenCalledWith(host);
  });

  it('swallows the browser’s dblclick that follows the fallback', () => {
    const handled = vi.fn();
    document.addEventListener('dblclick', handled);
    shadowTap(100, 100);
    shadowTap(100, 100);
    fromInside(new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, detail: 2 }));
    document.removeEventListener('dblclick', handled);
    expect(onDoubleTap).toHaveBeenCalledTimes(1);
    expect(handled).not.toHaveBeenCalled();
  });
});
