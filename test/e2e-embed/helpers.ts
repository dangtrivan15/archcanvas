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

/**
 * The viewport's transform once it has stopped moving. The canvas ignores navigation while a dive or climb tweens,
 * so a click that navigates waits for this first.
 */
export async function settledTransform(page: Page): Promise<string> {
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
