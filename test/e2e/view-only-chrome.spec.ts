import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openViewOnlyMemoryProject, VIEW_ONLY_DETAIL } from './helpers/memoryProject';
import { boxOf, centre, drag, node } from './helpers/zoneProject';
import { waitForViewportToSettle } from './e2e-helpers';

const MAIN = '.archcanvas/main.yaml';
const FILES = {
  [MAIN]: `apiVersion: v1
project: { name: Copy }
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
  - { id: db, type: data/database, displayName: DB, position: { x: 400, y: 0 } }
edges:
  - from: { node: api }
    to: { node: db }
`,
};

async function openCopy(page: Page) {
  await page.goto('/');
  await openViewOnlyMemoryProject(page, FILES);
  await expect(node(page, 'api')).toBeVisible();
  await waitForViewportToSettle(page);
}

/** What an edit would change: every canvas's data, and which canvases are dirty. */
const graphState = (page: Page) =>
  page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).__archcanvas_fileStore__.getState();
    return JSON.stringify({
      canvases: [...s.project.canvases.entries()].map(([id, c]: [string, { data: unknown }]) => [id, c.data]),
      dirty: [...s.dirtyCanvases],
    });
  });

const writes = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__writes__ as string[]);

const viewportTransform = (page: Page) =>
  page.locator('[data-testid="main-canvas"] .react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);

const inButtons = (page: Page, name: RegExp) => page.getByRole('button', { name });

test.describe('view-only chrome @view', () => {
  test('the chip says View only, and on tap says what that means', async ({ page }) => {
    await openCopy(page);
    const chip = page.getByRole('button', { name: 'View only' });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.getByRole('tooltip')).toHaveText(`A copy from ${VIEW_ONLY_DETAIL}. Changes can't be saved here.`);
  });

  test('no Add Node, Auto Layout, Undo, Redo or Save; the read tools stay', async ({ page }) => {
    await openCopy(page);
    for (const name of [/^Add Node/, /^Auto Layout/, /^Undo/, /^Redo/]) await expect(inButtons(page, name)).toHaveCount(0);
    for (const name of [/^Select/, /^Pan/, /^Search/, /^Key/]) await expect(inButtons(page, name)).toHaveCount(1);

    await page.getByRole('menuitem', { name: 'File' }).click();
    await expect(page.getByRole('menuitem', { name: /^Export/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /^Save/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: 'Edit' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'View' }).click();
    await expect(page.getByRole('menuitem', { name: 'Fit View' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Auto Layout' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: 'Registry' }).click();
    await expect(page.getByRole('menuitem', { name: 'Check for Updates' })).toHaveCount(0);
  });

  test('the context menu on a node offers no Delete, Cut or Duplicate', async ({ page }) => {
    await openCopy(page);
    await node(page, 'api').click({ button: 'right' });
    await expect(page.getByText('View Properties')).toBeVisible();
    for (const text of ['Delete', 'Cut', 'Duplicate', 'Add Note']) await expect(page.getByText(text, { exact: true })).toHaveCount(0);
  });

  test('the palette lists no edit or pin commands', async ({ page }) => {
    await openCopy(page);
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('option', { name: /^Fit View/ })).toBeVisible();
    for (const name of [/^Save/, /^Undo/, /^Redo/, /^Auto Layout/, /^Delete Selection/, /^New from Template/, /^Create Subsystem/, /Update pinned project/]) {
      await expect(page.getByRole('option', { name })).toHaveCount(0);
    }
    await page.locator('[cmdk-input]').fill('+');
    await expect(page.locator('[cmdk-item]')).toHaveCount(0);
  });

  test('Delete, cut, paste, duplicate, undo, N and save change nothing and write nothing', async ({ page }) => {
    await openCopy(page);
    await node(page, 'api').click();
    const before = await graphState(page);
    for (const key of ['Delete', 'Backspace', 'ControlOrMeta+x', 'ControlOrMeta+v', 'ControlOrMeta+d', 'ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+s', 'n']) {
      await page.keyboard.press(key);
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[cmdk-input]')).toHaveCount(0);
    expect(await graphState(page)).toBe(before);
    await expect(page.getByTestId('node-count')).toHaveAttribute('data-count', '2');
    expect(await writes(page)).toEqual([]);
  });

  test('dragging empty canvas pans, and dragging a node moves nothing', async ({ page }) => {
    await openCopy(page);
    const start = await viewportTransform(page);
    const api = await boxOf(page, 'api');
    const empty = { x: api.x + api.width / 2, y: api.y + api.height + 160 };
    await drag(page, empty, { x: empty.x + 90, y: empty.y + 60 });
    expect(await viewportTransform(page)).not.toBe(start);

    const settled = await boxOf(page, 'api');
    const settledGraph = await graphState(page);
    const from = centre(settled);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 3, from.y + 3);
    await page.mouse.move(from.x + 80, from.y + 50, { steps: 5 });
    await page.mouse.up();
    expect(await graphState(page)).toBe(settledGraph);
    expect(await writes(page)).toEqual([]);
  });

  for (const mode of ['light', 'dark'] as const) {
    test(`the chip text has 4.5:1 contrast in ${mode} mode`, async ({ page }) => {
      await page.goto('/');
      await page.evaluate((m) => localStorage.setItem('archcanvas:theme', JSON.stringify({ mode: m })), mode);
      await page.reload();
      await openViewOnlyMemoryProject(page, FILES);
      const chip = page.getByTestId('view-only-chip');
      await expect(chip).toBeVisible();
      const ratio = await chip.evaluate((el) => {
        const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const lum = ([r, g, b]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        const style = getComputedStyle(el);
        const [a, b] = [lum(parse(style.color)), lum(parse(style.backgroundColor))];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      console.log(`chip contrast (${mode}): ${ratio.toFixed(2)}`);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(await page.evaluate(() => document.documentElement.dataset.mode)).toBe(mode);
    });
  }
});
