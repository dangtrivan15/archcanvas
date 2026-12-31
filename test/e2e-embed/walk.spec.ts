import { expect, test, type Page } from '@playwright/test';
import type { ArchCanvasEvent } from '@archcanvas/react';
import { canvas, events, focusInBox, openDemo, settledTransform } from './helpers';

/** The change walk: the list of every change against a handed baseline, in the host's order, and a step's effects. */

const box = (page: Page) => page.locator('#box');
const flowNode = (page: Page, id: string) => canvas(page).locator(`.react-flow__node[data-id="${id}"]`);
const breadcrumb = (page: Page) => box(page).getByTestId('breadcrumb');
const list = (page: Page) => box(page).getByRole('listbox', { name: 'Changes' });
const options = (page: Page) => list(page).getByRole('option');
const row = (page: Page, name: string) => options(page).filter({ hasText: name });
const ofType = async (page: Page, type: ArchCanvasEvent['type']) =>
  (await events(page)).filter((event) => event.type === type);

/**
 * The chosen node, once the viewport has settled, where the walk's fit puts it: centred in the pane, or as far right
 * of the centre as keeps it clear of the list (by the fit's gap, inside the tolerance).
 */
async function expectCentred(page: Page, id: string): Promise<void> {
  const TOLERANCE = 30;
  await settledTransform(page);
  // Read until it holds: two equal samples can come just before the arrival fit starts to move the view.
  await expect(async () => {
    const pane = (await canvas(page).locator('.react-flow__pane').boundingBox())!;
    const node = (await flowNode(page, id).boundingBox())!;
    const panel = (await box(page).getByTestId('change-list').boundingBox())!;
    const listRight = panel.x + panel.width;
    expect(node.x).toBeGreaterThanOrEqual(listRight);
    const expectedX = Math.max(pane.x + pane.width / 2, listRight + node.width / 2);
    expect(Math.abs(node.x + node.width / 2 - expectedX)).toBeLessThanOrEqual(TOLERANCE);
    expect(Math.abs(node.y + node.height / 2 - (pane.y + pane.height / 2))).toBeLessThanOrEqual(TOLERANCE);
  }).toPass({ timeout: 5000 });
}

const NEXT = 'Next change';
const PREVIOUS = 'Previous change';
const EVENTS_WHY = 'The queue is renamed so its name says what it carries.';
const SEARCH_WHY = 'Search is new: the catalog reads from it.';

test('(a) the list shows with its count, the notes first in their order, and no step chosen', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' && message.text().startsWith('[ChangeList]')) warnings.push(message.text());
  });
  await openDemo(page, 'files=v2&baseline=v1&notes=walk');
  // V2 against V1: `search` added, `reports` removed, `db` and `events` renamed: four steps. The unmatched note adds none.
  await expect(box(page).getByTestId('change-list')).toContainText('Changes (4)');
  await expect(options(page)).toHaveCount(4);
  await expect(options(page).nth(0)).toContainText('Order Event Stream');
  await expect(options(page).nth(1)).toContainText('Product Search');
  await expect(list(page).locator('[aria-selected="true"]')).toHaveCount(0);
  await expect(box(page).getByText(EVENTS_WHY)).toHaveCount(0);
  await expect(box(page).getByRole('button', { name: PREVIOUS })).toBeDisabled();
  // The unmatched note is named once, and the matched ones never.
  await expect.poll(() => warnings).toEqual(['[ChangeList] Change notes match no change: main:nowhere']);
});

test('(b) next opens orders, centres and selects its node, shows the why line and sends the selection', async ({ page }) => {
  await openDemo(page, 'files=v2&baseline=v1&notes=walk');
  await settledTransform(page);

  await box(page).getByRole('button', { name: NEXT }).click();

  await expect(breadcrumb(page)).toContainText('Orders');
  await expect(flowNode(page, 'events')).toBeVisible();
  await expect(flowNode(page, 'events').locator('.arch-node')).toHaveClass(/selected/);
  await expect(options(page).nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(box(page).getByText(EVENTS_WHY)).toBeVisible();
  await expect.poll(async () => (await ofType(page, 'selection')).at(-1)).toEqual({
    type: 'selection',
    nodes: ['orders:events'],
    edges: [],
  });
  // After the canvas's own arrival fit, which would frame all of orders.
  await expectCentred(page, 'events');
});

test('(c) next again goes back to the root and centres its search node', async ({ page }) => {
  await openDemo(page, 'files=v2&baseline=v1&notes=walk');
  await settledTransform(page);
  const next = box(page).getByRole('button', { name: NEXT });
  await next.click();
  await expect(breadcrumb(page)).toContainText('Orders');
  await settledTransform(page);

  await next.click();

  await expect(breadcrumb(page)).not.toContainText('Orders');
  await expect(flowNode(page, 'search')).toBeVisible();
  await expect(flowNode(page, 'search').locator('.arch-node')).toHaveClass(/selected/);
  await expect(box(page).getByText(SEARCH_WHY)).toBeVisible();
  await expect(box(page).getByText(EVENTS_WHY)).toHaveCount(0);
  await expect(box(page).getByRole('button', { name: PREVIOUS })).toBeEnabled();
  await expectCentred(page, 'search');
});

test('(d) choosing the removed reports marks its ghost as the walk focus', async ({ page }) => {
  await openDemo(page, 'files=v2&baseline=v1&notes=walk');
  await settledTransform(page);

  await row(page, 'Nightly Reports').click();

  const focused = canvas(page).locator('.arch-node.diff-walk-focus');
  await expect(focused).toHaveCount(1);
  await expect(focused).toContainText('Nightly Reports');
  await expect(row(page, 'Nightly Reports')).toHaveAttribute('aria-selected', 'true');
});

test('(e) the arrow keys in the list move the step and keep focus in the list', async ({ page }) => {
  await openDemo(page, 'files=v2&baseline=v1&notes=walk');
  await settledTransform(page);
  await list(page).focus();

  await page.keyboard.press('ArrowDown');
  await expect(options(page).nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(breadcrumb(page)).toContainText('Orders');
  await settledTransform(page);

  await page.keyboard.press('ArrowDown');
  await expect(options(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(breadcrumb(page)).not.toContainText('Orders');
  await expect(flowNode(page, 'search').locator('.arch-node')).toHaveClass(/selected/);
  expect(await focusInBox(page)).toMatchObject({ role: 'listbox' });
  await settledTransform(page);

  await page.keyboard.press('ArrowUp');
  await expect(options(page).nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(breadcrumb(page)).toContainText('Orders');
  expect(await focusInBox(page)).toMatchObject({ role: 'listbox' });
});

test('(f) v3 against v2 lists the removed orders subsystem as one step, and its removed edge', async ({ page }) => {
  await openDemo(page, 'files=v3&baseline=v2');

  await expect(box(page).getByTestId('change-list')).toContainText('Changes (2)');
  await expect(options(page)).toHaveCount(2);
  await expect(row(page, 'Orders').filter({ hasNotText: '→' })).toHaveCount(1);
  await expect(row(page, '→')).toHaveCount(1);
  await expect(row(page, '→')).toContainText('API Gateway');
});

test('(g) a step that leaves the root saves its view: going back by the breadcrumb restores it, not a fresh fit', async ({ page }) => {
  await openDemo(page, 'files=v2&baseline=v1&notes=walk');
  const opened = await settledTransform(page);
  // The root panned away from its opening fit: a fresh fit on the way back would not land here.
  await box(page).getByRole('button', { name: /^Pan/ }).click();
  const pane = (await canvas(page).locator('.react-flow__pane').boundingBox())!;
  const from = { x: pane.x + pane.width / 2, y: pane.y + 160 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 150, from.y - 90, { steps: 8 });
  await page.mouse.up();
  const left = await settledTransform(page);
  // Had the drag not panned, the fresh fit the root gets without the saved view would pass for it.
  expect(left).not.toBe(opened);

  await box(page).getByRole('button', { name: NEXT }).click();
  await expect(breadcrumb(page)).toContainText('Orders');
  await settledTransform(page);
  await breadcrumb(page).getByRole('button', { name: 'Root' }).click();

  await expect(breadcrumb(page)).not.toContainText('Orders');
  expect(await settledTransform(page)).toBe(left);
});

test.describe('in a box 400 px wide', () => {
  // The demo's box spans the page, inside the body's 8 px margins; tall enough that the whole box is in the window.
  test.use({ viewport: { width: 416, height: 1200 } });

  test('(h) the list is one bar under the breadcrumb, and a step is centred in the canvas below it with the details panel closed', async ({ page }) => {
    // A box short enough that a step centred in the whole pane would sit under the bar: only the fit's top inset
    // keeps it below.
    await openDemo(page, 'files=v2&baseline=v1&notes=walk&box-height=400');
    await settledTransform(page);
    const bar = box(page).getByTestId('change-bar');
    const details = box(page).getByTestId('details-overlay');
    await expect(bar).toContainText('– / 4');
    await expect(box(page).getByTestId('change-list')).toHaveCount(0);
    await expect(list(page)).toHaveCount(0);

    await bar.getByRole('button', { name: NEXT }).click();

    await expect(breadcrumb(page)).toContainText('Orders');
    await expect(bar).toContainText('1 / 4');
    await expect(bar.getByText(EVENTS_WHY)).toBeVisible();
    await expect(flowNode(page, 'events').locator('.arch-node')).toHaveClass(/selected/);
    await settledTransform(page);
    await expect(async () => {
      const pane = (await canvas(page).locator('.react-flow__pane').boundingBox())!;
      const below = (await bar.boundingBox())!;
      const node = (await flowNode(page, 'events').boundingBox())!;
      // The fit's top inset: the bar's bottom edge and its 15 px gap (ChangeList FIT_GAP_PX), within a pixel or two.
      const clear = below.y + below.height + 15;
      // Centred in the whole pane, the node would start above that line: the case is one the inset decides.
      expect(pane.y + pane.height / 2 - node.height / 2).toBeLessThan(clear - 5);
      expect(node.y).toBeGreaterThanOrEqual(clear - 2);
      expect(node.y + node.height).toBeLessThanOrEqual(pane.y + pane.height);
      expect(node.x).toBeGreaterThanOrEqual(pane.x);
      expect(node.x + node.width).toBeLessThanOrEqual(pane.x + pane.width);
    }).toPass({ timeout: 5000 });
    await expect(details).toHaveCount(0);

    // A tap on the step's node opens the details panel, as it does for any node.
    await flowNode(page, 'events').click();
    await expect(details).toBeVisible();
  });

  test('(i) ☰ opens the full list as a sheet, and a row chosen there closes it', async ({ page }) => {
    await openDemo(page, 'files=v2&baseline=v1&notes=walk');
    await settledTransform(page);
    const all = box(page).getByRole('button', { name: 'All changes' });

    await all.click();
    await expect(all).toHaveAttribute('aria-expanded', 'true');
    await expect(options(page)).toHaveCount(4);
    await row(page, 'Product Search').click();

    await expect(list(page)).toHaveCount(0);
    await expect(all).toHaveAttribute('aria-expanded', 'false');
    await expect(box(page).getByTestId('change-bar')).toContainText('2 / 4');
    await expect(flowNode(page, 'search').locator('.arch-node')).toHaveClass(/selected/);
  });
});
