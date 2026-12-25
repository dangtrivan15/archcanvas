import { expect, test, type Page } from '@playwright/test';
import type { ArchCanvasEvent } from '@archcanvas/react';
import { canvas, clickEmptyCanvas, events, openDemo, settledTransform } from './helpers';

/** The host's review flow: hand in a copy and a before, see what changed, including a change of base version. */

const box = (page: Page) => page.locator('#box');
const flowNode = (page: Page, id: string) => canvas(page).locator(`.react-flow__node[data-id="${id}"]`);
const ofType = async (page: Page, type: ArchCanvasEvent['type']) =>
  (await events(page)).filter((event) => event.type === type);
const settle = (page: Page, ms = 500) => page.evaluate((t) => new Promise((resolve) => setTimeout(resolve, t)), ms);
const breadcrumb = (page: Page) => box(page).getByTestId('breadcrumb');
const diffIndicator = (page: Page) => box(page).getByTestId('diff-indicator');

async function diveIntoOrders(page: Page): Promise<void> {
  await flowNode(page, 'orders').dblclick();
  await expect(flowNode(page, 'events')).toBeVisible();
  await expect(breadcrumb(page)).toContainText('Orders');
  // Navigation is locked while the dive tweens: wait for it, then act once.
  await settledTransform(page);
}

test('(a) the same files again, as a new array, send no event and leave the canvas as it was', async ({ page }) => {
  await openDemo(page);
  await flowNode(page, 'web').click();
  await expect(flowNode(page, 'web').locator('.arch-node')).toHaveClass(/selected/);
  await settle(page, 300);
  // A mark on the element itself: a reload of the canvas would replace it.
  await flowNode(page, 'web').evaluate((el) => ((el as unknown as { __kept: boolean }).__kept = true));
  const before = (await events(page)).length;

  await page.evaluate(() => window.__demo!.setFiles('v1'));
  await settle(page);

  expect(await events(page)).toHaveLength(before);
  expect(await flowNode(page, 'web').evaluate((el) => (el as unknown as { __kept?: boolean }).__kept)).toBe(true);
  await expect(flowNode(page, 'web').locator('.arch-node')).toHaveClass(/selected/);
});

test('(b) a copy that still has the level keeps it, and shows the change inside it', async ({ page }) => {
  await openDemo(page);
  await diveIntoOrders(page);
  await expect(flowNode(page, 'events')).toContainText('Order Events');
  const navigates = (await ofType(page, 'navigate')).length;

  await page.evaluate(() => window.__demo!.setFiles('v2'));

  await expect(flowNode(page, 'events')).toContainText('Order Event Stream');
  await settle(page);
  expect(await ofType(page, 'navigate')).toHaveLength(navigates);
  await expect(breadcrumb(page)).toContainText('Orders');
});

test('(c) a copy without the level climbs to the root with one navigate', async ({ page }) => {
  await openDemo(page);
  await diveIntoOrders(page);
  const navigates = (await ofType(page, 'navigate')).length;

  await page.evaluate(() => window.__demo!.setFiles('v3'));

  await expect(flowNode(page, 'web')).toBeVisible();
  await expect(breadcrumb(page)).not.toContainText('Orders');
  await settle(page);
  const after = await ofType(page, 'navigate');
  expect(after).toHaveLength(navigates + 1);
  expect(after.at(-1)).toEqual({ type: 'navigate', canvas: 'main', path: ['main'] });
});

test('(d) a baseline turns the overlay on at ready, with the counts the two copies imply', async ({ page }) => {
  await openDemo(page, 'files=v2&baseline=v1');
  // V2 against V1: `search` added and `reports` removed on the root, `db` renamed on the root and `events` renamed
  // inside orders: 1 added, 1 removed and 2 modified.
  await expect(diffIndicator(page)).toHaveText('Diff: +1 −1 ~2 vs baseline');
  await expect(box(page).getByTestId('diff-filter-bar')).toContainText('Diff vs baseline');

  await clickEmptyCanvas(page);
  await page.keyboard.press('Meta+k');
  const palette = box(page).getByPlaceholder(/Type a command or search/);
  await expect(palette).toBeVisible();
  await palette.fill('diff overlay');
  await expect(box(page).getByText('Compare with the baseline')).toBeVisible();
});

test('(e) a base node whose base version changed is marked modified, and nothing is marked against itself', async ({ page }) => {
  await openDemo(page, 'files=ext-b&baseline=ext-a');
  await expect(flowNode(page, 'cache')).toBeVisible();
  await expect(diffIndicator(page)).toHaveText('Diff: ~1 vs baseline');
  await expect(flowNode(page, 'db').locator('.arch-node')).toHaveClass(/diff-modified/);
  await expect(flowNode(page, 'db').locator('.arch-node-diff-badge')).toHaveText('~ Modified');
  await expect(canvas(page).locator('.arch-node.diff-modified')).toHaveCount(1);
  await expect(canvas(page).locator('.arch-node-diff-badge')).toHaveCount(1);
});

test('(e, control) the same copy as its own baseline marks nothing', async ({ page }) => {
  await openDemo(page, 'files=ext-b&baseline=ext-b');
  await expect(flowNode(page, 'db')).toBeVisible();
  await expect(diffIndicator(page)).toHaveText('No changes vs baseline');
  await settle(page);
  await expect(canvas(page).locator('[class*="diff-"]')).toHaveCount(0);
  await expect(canvas(page).locator('.arch-node-diff-badge')).toHaveCount(0);
});

test('(f) a baseline whose vendored base is damaged sends one non-fatal load-failed naming the baseline, and the box shows the copy', async ({ page }) => {
  await openDemo(page, 'files=ext-b&baseline=ext-a-broken');
  await expect(flowNode(page, 'cache')).toBeVisible();
  await settle(page);
  const errors = await ofType(page, 'error');
  expect(errors).toEqual([
    { type: 'error', code: 'load-failed', message: expect.stringMatching(/^The baseline's base: /), fatal: false },
  ]);
  expect(await ofType(page, 'ready')).toHaveLength(1);
  // The copy handed as `files`: its own node and its base's `db`, at the pin of revision B.
  await expect(flowNode(page, 'db')).toBeVisible();
  await expect(box(page).getByTestId('extends-indicator')).toContainText('bbbbbbb');
});

test('(g) View on GitHub sends openExternal with the base\'s address and opens no page', async ({ page, context }) => {
  await openDemo(page, 'files=ext-a');
  await expect(flowNode(page, 'cache')).toBeVisible();
  const pages = context.pages().length;
  const before = (await ofType(page, 'openExternal')).length;

  await box(page).getByTestId('extends-indicator').click();
  await box(page).getByRole('menuitem', { name: 'View on GitHub' }).click();

  await expect.poll(async () => (await ofType(page, 'openExternal')).length).toBe(before + 1);
  expect((await ofType(page, 'openExternal')).at(-1)).toEqual({
    type: 'openExternal',
    url: `https://github.com/acme/core/tree/${'a'.repeat(40)}`,
  });
  await settle(page);
  expect(await ofType(page, 'openExternal')).toHaveLength(before + 1);
  expect(context.pages()).toHaveLength(pages);
});

declare global {
  interface Window {
    __demo?: import('../../demo/main').Demo;
  }
}
