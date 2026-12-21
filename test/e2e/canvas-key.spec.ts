import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';
import { openMemoryProject } from './helpers/memoryProject';

type Box = { x: number; y: number; width: number; height: number };

const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const keyButton = (page: Page) => page.getByRole('button', { name: 'Key', exact: true });
const canvasKey = (page: Page) => page.getByTestId('canvas-key');
const canvas = (page: Page) => page.getByTestId('main-canvas');

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no box');
  return box;
}

test('the Key button opens the Key beside the zoom controls', { tag: '@view' }, async ({ page }) => {
  await gotoApp(page);
  await expect(canvasKey(page)).toBeHidden();

  await keyButton(page).click();
  await expect(canvasKey(page)).toBeVisible();
  await expect(keyButton(page)).toHaveAttribute('data-active', 'true');

  const key = await boxOf(canvasKey(page));
  const controls = await boxOf(canvas(page).locator('.react-flow__controls'));
  expect(intersects(key, controls)).toBe(false);
  // Beside them: to their right, sharing their bottom edge.
  expect(key.x).toBeGreaterThanOrEqual(controls.x + controls.width);
  expect(Math.abs(key.y + key.height - (controls.y + controls.height))).toBeLessThanOrEqual(1);
});

test('it appears at full opacity on the first frame', { tag: '@view' }, async ({ page }) => {
  await gotoApp(page);
  await keyButton(page).click();
  // Read once, without retrying: a panel that fades or slides in is part-way there right after the click.
  const style = await canvasKey(page).evaluate((el) => {
    const s = getComputedStyle(el);
    return { opacity: s.opacity, transform: s.transform };
  });
  expect(style).toEqual({ opacity: '1', transform: 'none' });
});

test('it lists the outlines, the cloud mark and the colors', { tag: '@view' }, async ({ page }) => {
  await gotoApp(page);
  await keyButton(page).click();
  const key = canvasKey(page);

  await expect(key.getByRole('list', { name: 'Outlines' }).getByRole('listitem')).toHaveText([
    'Runs code',
    'Keeps data',
    'Carries messages',
    'Where requests come in',
    'Holds other nodes',
  ]);
  for (const shape of ['rectangle', 'cylinder', 'pipe', 'stadium', 'container']) {
    await expect(key.locator(`.arch-node.node-shape-${shape}`)).toBeVisible();
  }

  const cloud = key.getByRole('list', { name: 'Cloud mark' }).getByRole('listitem');
  await expect(cloud).toHaveText(["On a zone: runs on someone else's infrastructure (cloud account, vendor)"]);
  await expect(cloud.locator('svg.lucide-cloud')).toBeVisible();
  await expect(cloud.locator('svg.lucide-cloud-cog')).toBeVisible();

  await expect(key.getByRole('list', { name: 'Namespace colors' }).getByRole('listitem')).toHaveText([
    'Compute',
    'Data',
    'Messaging',
    'Network',
    'Client',
    'Integration',
    'Security',
    'Observability',
    'AI',
  ]);
});

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
for (const mode of ['light', 'dark'] as const) {
  test(`the Zones rows draw the heavy and the thin frame line (${mode})`, { tag: '@view' }, async ({ page }) => {
    await page.addInitScript((m) => {
      localStorage.setItem('archcanvas:theme', JSON.stringify({ palette: 'rose-pine', mode: m, uiScale: 100 }));
    }, mode);
    await gotoApp(page);
    await expect(page.locator('html')).toHaveAttribute('data-mode', mode);
    await keyButton(page).click();
    const zones = canvasKey(page).getByRole('list', { name: 'Zones' });
    await expect(zones.getByRole('listitem')).toHaveText(['Trust boundary: sets a trust level', 'Zone: groups']);
    const line = (kind: 'trust' | 'group') => zones.locator(`.zone-frame.zone-frame-${kind}`).evaluate((el) => {
      const s = getComputedStyle(el);
      return { width: parseFloat(s.borderTopWidth), style: s.borderTopStyle, color: s.borderTopColor };
    });
    const token = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
    const heavy = await line('trust');
    const thin = await line('group');
    expect([heavy.style, thin.style]).toEqual(['solid', 'solid']);
    expect(thin.width).toBeGreaterThanOrEqual(1);
    expect(heavy.width).toBeGreaterThan(thin.width);
    expect(heavy.color).toBe(rgb(await token('--color-frame-strong')));
    expect(thin.color).toBe(rgb(await token('--color-frame-faint')));
  });
}

test('Escape closes it, and a second click closes it', { tag: '@view' }, async ({ page }) => {
  await gotoApp(page);

  await keyButton(page).click();
  await expect(canvasKey(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(canvasKey(page)).toBeHidden();

  await keyButton(page).click();
  await expect(canvasKey(page)).toBeVisible();
  await keyButton(page).click();
  await expect(canvasKey(page)).toBeHidden();
});

test('Escape with a node selected closes only the Key first', { tag: '@view' }, async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  const main = [
    'apiVersion: v1',
    'project:',
    '  name: Key',
    'nodes:',
    '  - id: api',
    '    type: compute/service',
    '    displayName: API',
    '    position: { x: 0, y: 0 }',
    '',
  ].join('\n');
  await openMemoryProject(page, { '.archcanvas/main.yaml': main }, 'key');
  const node = canvas(page).locator('.react-flow__node[data-id="api"] .arch-node');

  await node.click();
  await expect(node).toHaveClass(/selected/);
  await keyButton(page).click();
  await expect(canvasKey(page)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(canvasKey(page)).toBeHidden();
  await expect(node).toHaveClass(/selected/);

  // The canvas's own Escape (useCanvasKeyboard) clears the selection.
  await page.keyboard.press('Escape');
  await expect(node).not.toHaveClass(/selected/);
});

test('on a short canvas the Key stays inside it', { tag: '@view' }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await gotoApp(page);
  await keyButton(page).click();
  await expect(canvasKey(page)).toBeVisible();

  const key = await boxOf(canvasKey(page));
  const area = await boxOf(canvas(page));
  expect(key.y).toBeGreaterThanOrEqual(area.y);
  expect(key.y + key.height).toBeLessThanOrEqual(area.y + area.height);

  // Whatever doesn't fit scrolls: the last color can still be reached, inside the Key.
  const last = canvasKey(page).getByText('AI', { exact: true });
  await last.scrollIntoViewIfNeeded();
  const row = await boxOf(last);
  expect(row.y).toBeGreaterThanOrEqual(key.y);
  expect(row.y + row.height).toBeLessThanOrEqual(key.y + key.height);
});
