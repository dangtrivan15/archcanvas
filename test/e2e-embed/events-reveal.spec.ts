import { expect, test, type Page } from '@playwright/test';
import type { ArchCanvasEvent } from '@archcanvas/react';
import { events, openDemo } from './helpers';

/** The contract's event stream and handle, from the host's side: what it hears, and when. */

const canvas = (page: Page) => page.locator('#box [data-testid="main-canvas"]');
const flowNode = (page: Page, id: string) => canvas(page).locator(`.react-flow__node[data-id="${id}"]`);
const transform = (page: Page) =>
  canvas(page).locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);
const ofType = async (page: Page, type: ArchCanvasEvent['type']) =>
  (await events(page)).filter((event) => event.type === type);

/** The viewport's transform once it has stopped moving. */
async function settledTransform(page: Page): Promise<string> {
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

test('(a) the first events are ready, navigate, an empty selection and issues, whose total is its findings', async ({ page }) => {
  await openDemo(page);
  const first = (await events(page)).filter((event) => event.type !== 'error').slice(0, 4);
  expect(first.map((event) => event.type)).toEqual(['ready', 'navigate', 'selection', 'issues']);
  expect(first[1]).toEqual({ type: 'navigate', canvas: 'main', path: ['main'] });
  expect(first[2]).toEqual({ type: 'selection', nodes: [], edges: [] });
  const issues = first[3] as Extract<ArchCanvasEvent, { type: 'issues' }>;
  expect(issues.summary.total).toBe(issues.findings.length);
});

test('(b) a click sends one selection, a second click on the same node none, a dive one navigate', async ({ page }) => {
  await openDemo(page);
  await expect(flowNode(page, 'web')).toBeVisible();
  await flowNode(page, 'web').click();
  await expect.poll(async () => (await ofType(page, 'selection')).length).toBe(2);
  expect((await ofType(page, 'selection')).at(-1)).toEqual({ type: 'selection', nodes: ['main:web'], edges: [] });

  const before = (await events(page)).length;
  await flowNode(page, 'web').click();
  // Give a wrongly sent event time to arrive: a round trip through the page's own event loop.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect(await events(page)).toHaveLength(before);

  await flowNode(page, 'orders').dblclick();
  await expect.poll(async () => (await ofType(page, 'navigate')).length).toBe(2);
  expect((await ofType(page, 'navigate')).at(-1)).toEqual({ type: 'navigate', canvas: 'orders', path: ['main', 'orders'] });
});

test('(c) reveal selects and shows a node of a child canvas, and sends nothing for an address that is not there', async ({ page }) => {
  await openDemo(page);
  expect(await page.evaluate(() => window.__demo!.reveal('orders:events'))).toBe(true);
  await expect.poll(async () => (await ofType(page, 'selection')).at(-1)).toEqual({
    type: 'selection',
    nodes: ['orders:events'],
    edges: [],
  });
  const target = flowNode(page, 'events');
  await expect(target).toBeVisible();
  await settledTransform(page);
  const [node, view] = await Promise.all([target.boundingBox(), canvas(page).boundingBox()]);
  expect(node!.x).toBeGreaterThanOrEqual(view!.x);
  expect(node!.y).toBeGreaterThanOrEqual(view!.y);
  expect(node!.x + node!.width).toBeLessThanOrEqual(view!.x + view!.width);
  expect(node!.y + node!.height).toBeLessThanOrEqual(view!.y + view!.height);

  const before = (await events(page)).length;
  expect(await page.evaluate(() => window.__demo!.reveal('main:nope'))).toBe(false);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect(await events(page)).toHaveLength(before);
});

test('(d) fitView puts a panned canvas back to the fitted view it had at ready', async ({ page }) => {
  await openDemo(page);
  await expect(flowNode(page, 'web')).toBeVisible();
  const fitted = await settledTransform(page);

  await page.locator('#box').getByRole('button', { name: /^Pan/ }).click();
  const pane = (await canvas(page).locator('.react-flow__pane').boundingBox())!;
  const from = { x: pane.x + pane.width / 2, y: pane.y + 160 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 150, from.y - 90, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => transform(page)).not.toBe(fitted);

  await page.locator('#fit-view').click();
  await expect.poll(() => transform(page)).toBe(fitted);
});

test('(e) mode=edit sends one non-fatal mode-unsupported and the box stays in view mode', async ({ page }) => {
  await openDemo(page, 'mode=edit');
  const errors = await ofType(page, 'error');
  expect(errors).toEqual([expect.objectContaining({ type: 'error', code: 'mode-unsupported', fatal: false })]);
  // View mode: no Add Node tool, and the canvas shows.
  await expect(flowNode(page, 'web')).toBeVisible();
  await expect(page.locator('#box').getByRole('button', { name: /^Add Node/ })).toHaveCount(0);
  await expect(page.locator('#box').getByRole('button', { name: /^Undo/ })).toHaveCount(0);
});

declare global {
  interface Window {
    __demo?: import('../../demo/main').Demo;
  }
}
