import { expect, test, type Page } from '@playwright/test';
import { clickEmptyCanvas, openDemo } from './helpers';

/**
 * A React host around the box. A key the box uses stays in the box, and every other event leaves it as it would leave
 * any element: so the host's own React handlers on the box's element hear each of the box's events once, and never a
 * key the box handled.
 */

const box = (page: Page) => page.locator('#box');
/** The toolbar's pressed tool, as its button's label. */
const pressedTool = (page: Page) =>
  box(page)
    .locator('button.toolbar-button[data-active="true"]:is([aria-label="Select (V)"], [aria-label="Pan (H)"])')
    .getAttribute('aria-label');
/** What the host's React `onClick` and `onKeyDown` on `#box` heard so far. */
const hostReact = (page: Page) =>
  page.evaluate(() => {
    const heard = window.__demo!.hostReact;
    return { clicks: heard.clicks, keys: [...heard.keys] };
  });
/** Forgets what the host's React handlers heard, so a case counts only its own events. */
const forget = (page: Page) =>
  page.evaluate(() => {
    const heard = window.__demo!.hostReact;
    heard.clicks = 0;
    heard.keys.length = 0;
  });

test('(a) one click in the box reaches the host\'s React onClick once', async ({ page }) => {
  await openDemo(page);
  expect((await hostReact(page)).clicks).toBe(0);
  // A part of the box with no click handler of its own: nothing inside the box stops the click on its way out.
  await box(page).getByTestId('status-bar').getByText(/^ArchCanvas v/).click();
  expect((await hostReact(page)).clicks).toBe(1);
});

test('(b) a key the box handles never reaches the host\'s React onKeyDown', async ({ page }) => {
  await openDemo(page);
  await clickEmptyCanvas(page);
  await forget(page);

  await page.keyboard.press('h');
  await expect.poll(() => pressedTool(page)).toBe('Pan (H)');
  expect((await hostReact(page)).keys).not.toContain('h');
});

test('(c) a key the box doesn\'t use reaches it exactly once', async ({ page }) => {
  await openDemo(page);
  await clickEmptyCanvas(page);
  await forget(page);

  // Neither keyboard hook nor any Escape layer handles Q (useCanvasKeyboard.ts, useAppKeyboard.ts).
  await page.keyboard.press('q');
  await expect.poll(async () => (await hostReact(page)).keys.filter((key) => key === 'q').length).toBe(1);
});
