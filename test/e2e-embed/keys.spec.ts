import { expect, test, type Page } from '@playwright/test';
import { clickEmptyCanvas, events, openDemo, settledTransform } from './helpers';

/**
 * Keys through the wall (spike §7): a key typed in the host page is the host's alone; with focus in the box, the
 * box's shortcuts act and the host never hears them, nor a key typed into one of the box's fields; a key the box
 * doesn't use passes out to the host.
 */

const box = (page: Page) => page.locator('#box');
/** The toolbar's pressed tool, as its button's label. */
const pressedTool = (page: Page) => box(page).locator('button.toolbar-button[data-active="true"]').getAttribute('aria-label');
/** The keys a `keydown` listener on the host's `window` heard since the last call. */
const hostKeys = (page: Page) => page.evaluate(() => window.__demo!.hostKeys.splice(0));

test('(a) keys typed in the host\'s field go into it, and the box does nothing with them', async ({ page }) => {
  await openDemo(page);
  await settledTransform(page);
  const field = page.locator('#host-field');
  await field.click();
  await hostKeys(page);

  await page.keyboard.type('vh');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ControlOrMeta+j');
  expect(await pressedTool(page)).toBe('Select (V)');
  await expect(box(page).getByTestId('status-bar')).toHaveCount(1);
  await expect(field).toHaveValue('v');
  expect(await hostKeys(page)).toEqual(expect.arrayContaining(['v', 'h', 'Backspace', 'j']));
});

test('(b) with focus on the box\'s canvas, H picks Pan and V Select, and the host hears neither', async ({ page }) => {
  await openDemo(page);
  await clickEmptyCanvas(page);
  await hostKeys(page);

  await page.keyboard.press('h');
  await expect.poll(() => pressedTool(page)).toBe('Pan (H)');
  await page.keyboard.press('v');
  await expect.poll(() => pressedTool(page)).toBe('Select (V)');
  expect(await hostKeys(page)).toEqual([]);
});

test('(c) Escape with the canvas Key open inside orders closes only the Key', async ({ page }) => {
  await openDemo(page);
  await box(page).locator('.react-flow__node[data-id="orders"]').dblclick();
  await expect(box(page).getByTestId('breadcrumb')).toContainText('Orders');
  await box(page).getByRole('button', { name: 'Key' }).click();
  const key = box(page).getByTestId('canvas-key');
  await expect(key).toBeVisible();
  // WebKit focuses no clicked button, so the click on the Key's button left focus outside the box; a click on the
  // canvas puts it back in.
  await clickEmptyCanvas(page);
  const breadcrumb = await box(page).getByTestId('breadcrumb').textContent();
  const navigations = (await events(page)).filter((event) => event.type === 'navigate').length;
  await hostKeys(page);

  await page.keyboard.press('Escape');
  await expect(key).toHaveCount(0);
  // Give a climb time to happen: it would send `navigate` and redraw the breadcrumb.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect.soft((await events(page)).filter((event) => event.type === 'navigate')).toHaveLength(navigations);
  expect.soft(await box(page).getByTestId('breadcrumb').textContent()).toBe(breadcrumb);
  expect(await hostKeys(page)).toEqual([]);
});

test('(d) keys typed into the box\'s palette go into it: the canvas ignores them and the host hears none', async ({ page }) => {
  await openDemo(page);
  await clickEmptyCanvas(page);
  await page.keyboard.press('ControlOrMeta+k');
  const input = box(page).getByPlaceholder(/Type a command or search/);
  await expect(input).toBeFocused();
  await hostKeys(page);

  await page.keyboard.type('vh');
  await page.keyboard.press('Backspace');
  expect(await pressedTool(page)).toBe('Select (V)');
  await expect(input).toHaveValue('v');
  expect(await hostKeys(page)).toEqual([]);
});

test('(e) with focus on the box\'s canvas, a key the box doesn\'t use reaches the host', async ({ page }) => {
  await openDemo(page);
  await clickEmptyCanvas(page);
  await hostKeys(page);
  // Neither keyboard hook nor any Escape layer handles Q (useCanvasKeyboard.ts, useAppKeyboard.ts).
  await page.keyboard.press('q');
  await expect.poll(() => hostKeys(page)).toEqual(['q']);
});
