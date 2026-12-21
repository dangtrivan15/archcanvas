import type { Page } from '@playwright/test';
import type { Point } from './zoneProject';

/**
 * Fingers held on the screen, as the touch events WebKit and Chromium make for them; Playwright's
 * touchscreen can only tap. `fingersDown` puts a finger at each point, on what is under the first;
 * `fingersMove` slides them to new points over ten frames and keeps them down; `fingersUp` lifts
 * them. Two fingers moved apart are a pinch.
 */
export const fingersDown = (page: Page, at: Point[]) =>
  page.evaluate((points) => {
    const target = document.elementFromPoint(points[0].x, points[0].y)!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = document as any;
    const touchAt = (id: number, { x, y }: { x: number; y: number }): Touch => {
      try {
        return new Touch({ identifier: id, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y });
      } catch {
        // WebKit has no Touch constructor.
        return d.createTouch(window, target, id, x, y, x, y);
      }
    };
    const list = (touches: Touch[]) => (typeof d.createTouchList === 'function' ? d.createTouchList(...touches) : touches);
    const send = (type: string, at: { x: number; y: number }[], down: boolean) => {
      const touches = at.map((p, i) => touchAt(i + 1, p));
      target.dispatchEvent(
        new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: down ? list(touches) : list([]),
          targetTouches: down ? list(touches) : list([]),
          changedTouches: list(touches),
        }),
      );
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__fingers = { at: points, send };
    send('touchstart', points, true);
  }, at);

export const fingersMove = (page: Page, to: Point[]) =>
  page.evaluate(async (to) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fingers = (window as any).__fingers;
    const from: { x: number; y: number }[] = fingers.at;
    for (let i = 1; i <= 10; i++) {
      fingers.at = from.map((p, k) => ({ x: p.x + ((to[k].x - p.x) * i) / 10, y: p.y + ((to[k].y - p.y) * i) / 10 }));
      fingers.send('touchmove', fingers.at, true);
      await new Promise((r) => requestAnimationFrame(r));
    }
  }, to);

export const fingersUp = (page: Page) =>
  page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__fingers.send('touchend', w.__fingers.at, false);
    delete w.__fingers;
  });
