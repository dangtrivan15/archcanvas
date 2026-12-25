import { expect, type Page } from '@playwright/test';
import type { ArchCanvasEvent } from '@archcanvas/react';
import type { Demo } from '../../demo/main';

/** The demo page's window: `__demo` is set once its CSS is in and before its first render. */
export type DemoWindow = Window & { __demo?: Demo };

/**
 * Opens the demo host page with `query` (`'files=v2&baseline=v1'`, with or without the `?`), and waits until the box
 * has sent `ready`.
 */
export async function openDemo(page: Page, query = ''): Promise<void> {
  const search = query.replace(/^\?/, '');
  await page.goto(search ? `/?${search}` : '/');
  await page.waitForFunction(() => (window as DemoWindow).__demo?.log.some((event) => event.type === 'ready'));
}

/** Every event the page's boxes have sent so far, in order. */
export const events = (page: Page): Promise<ArchCanvasEvent[]> =>
  page.evaluate(() => (window as DemoWindow).__demo!.log);

/** The first box's main canvas. */
export const canvas = (page: Page) => page.locator('#box [data-testid="main-canvas"]');

/** The canvas's React Flow viewport transform, as it is now. */
export const transform = (page: Page): Promise<string> =>
  canvas(page).locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);

/** The untouched view the canvas has before its first fit, as Chromium and WebKit write it. */
const isUntouched = (transform: string) => /^translate\(0px(?:, ?0px)?\) scale\(1\)$/.test(transform);

/**
 * The viewport's transform once it has stopped moving. The canvas ignores navigation while a dive or climb tweens,
 * so a click that navigates waits for this first. Never the untouched view: the box always opens on a fit of a
 * non-empty project, and on a loaded machine the fit can land after two equal samples of the untouched view.
 */
export async function settledTransform(page: Page): Promise<string> {
  await expect.poll(async () => isUntouched(await transform(page))).toBe(false);
  let last = '';
  await expect
    .poll(async () => {
      const now = await transform(page);
      const same = now === last;
      last = now;
      return same;
    }, { intervals: [250] })
    .toBe(true);
  return last;
}

/** Opens View ▸ Appearance… in the first box, and returns its dialog once it shows. */
export async function openAppearance(page: Page) {
  const box = page.locator('#box');
  await box.getByRole('menubar').getByText('View', { exact: true }).click();
  await box.getByRole('menuitem', { name: 'Appearance…' }).click();
  const dialog = box.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The box's `.ac-root`, the area the workbench draws in. */
export const boxRoot = (page: Page) => page.locator('#box .ac-root');

/** The focused element inside the box's shadow root, as its tag, role and text; null when focus is not in the box. */
export const focusInBox = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector('#box > div')!.shadowRoot!.activeElement;
    return el && { tag: el.tagName, role: el.getAttribute('role'), text: (el.textContent ?? '').trim() };
  });

/**
 * Clicks a point of the canvas with nothing on it, inside the window: it activates the box and focuses the canvas.
 * Waits for the viewport to settle first, so the point stays empty.
 */
export async function clickEmptyCanvas(page: Page): Promise<void> {
  await settledTransform(page);
  const pane = (await canvas(page).locator('.react-flow__pane').boundingBox())!;
  const bottom = Math.min(pane.y + pane.height, page.viewportSize()!.height) - 20;
  const point = await page.evaluate(
    ({ left, right, top, bottom }) => {
      const root = document.querySelector('#box > div')!.shadowRoot!;
      for (let y = top; y < bottom; y += 20) {
        for (let x = left; x < right; x += 40) {
          if (root.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
        }
      }
      return null;
    },
    { left: pane.x + 20, right: pane.x + pane.width - 20, top: pane.y + 60, bottom },
  );
  if (!point) throw new Error('clickEmptyCanvas: no empty point on the canvas');
  await page.mouse.click(point.x, point.y);
}

/** The host page's vertical scroll. */
export const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** Puts the pointer over the canvas, in its visible part, and turns the wheel. */
export async function wheelOverCanvas(page: Page, deltaY: number): Promise<void> {
  const area = (await canvas(page).boundingBox())!;
  const top = Math.max(area.y, 0);
  const bottom = Math.min(area.y + area.height, page.viewportSize()!.height);
  await page.mouse.move(area.x + area.width / 2, (top + bottom) / 2);
  await page.mouse.wheel(0, deltaY);
}

/** Waits long enough for a turn of the wheel to have moved the canvas or the page: a few frames on the page's loop. */
export const settleWheel = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
