import { describe, it, expect } from 'vitest';
import { watchWindowControls, windowControlsCover, type WindowShape } from '@/platform/windowControls';

const IPAD_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

/** A Home Screen app on an 11-inch iPad Pro (834 × 1194 points), full screen in landscape. */
const fullScreen: WindowShape = {
  standalone: true,
  touchPoints: 5,
  userAgent: IPAD_UA,
  innerWidth: 1194,
  screenWidth: 834,
  screenHeight: 1194,
  landscape: true,
};

describe('windowControlsCover', () => {
  it('is true for a Home Screen app in a window', () => {
    expect(windowControlsCover({ ...fullScreen, innerWidth: 800 })).toBe(true);
    expect(windowControlsCover({ ...fullScreen, landscape: false, innerWidth: 600 })).toBe(true);
  });

  it('is false for a full-screen app in either orientation, however the screen is reported', () => {
    expect(windowControlsCover(fullScreen)).toBe(false);
    expect(windowControlsCover({ ...fullScreen, landscape: false, innerWidth: 834 })).toBe(false);
    expect(windowControlsCover({ ...fullScreen, screenWidth: 1194, screenHeight: 834 })).toBe(false);
    expect(windowControlsCover({ ...fullScreen, screenWidth: 1194, screenHeight: 834, landscape: false, innerWidth: 834 })).toBe(false);
  });

  it('is false for a Safari tab, a Mac and an iPhone', () => {
    expect(windowControlsCover({ ...fullScreen, standalone: false, innerWidth: 800 })).toBe(false);
    expect(windowControlsCover({ ...fullScreen, touchPoints: 0, innerWidth: 800 })).toBe(false);
    expect(windowControlsCover({ ...fullScreen, userAgent: IPHONE_UA, innerWidth: 300 })).toBe(false);
  });
});

/** A window whose width and display mode the test sets; events reach the watcher as in a browser. */
function fakeWindow(innerWidth: number) {
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  const orientation = Object.assign(new EventTarget(), { type: 'landscape-primary' });
  const standalone = Object.assign(new EventTarget(), { matches: true });
  Object.assign(win, {
    document,
    innerWidth,
    navigator: { maxTouchPoints: 5, userAgent: IPAD_UA },
    screen: { width: 834, height: 1194, orientation },
    matchMedia: (q: string) => (q === '(display-mode: standalone)' ? standalone : { matches: false }),
  });
  return { win: win as unknown as Window, set: (w: number) => Object.assign(win, { innerWidth: w }), standalone };
}

const marked = () => document.documentElement.hasAttribute('data-window-controls');

describe('watchWindowControls', () => {
  it('marks the root while the controls cover the page and follows resizes until stopped', () => {
    const { win, set } = fakeWindow(1194);
    const stop = watchWindowControls(win);
    expect(marked()).toBe(false);

    set(800);
    win.dispatchEvent(new Event('resize'));
    expect(marked()).toBe(true);

    set(1194);
    win.dispatchEvent(new Event('resize'));
    expect(marked()).toBe(false);

    stop();
    set(800);
    win.dispatchEvent(new Event('resize'));
    expect(marked()).toBe(false);
  });

  it('follows a change of display mode', () => {
    const { win, standalone } = fakeWindow(800);
    standalone.matches = false;
    const stop = watchWindowControls(win);
    expect(marked()).toBe(false);

    standalone.matches = true;
    standalone.dispatchEvent(new Event('change'));
    expect(marked()).toBe(true);
    stop();
    document.documentElement.removeAttribute('data-window-controls');
  });
});
