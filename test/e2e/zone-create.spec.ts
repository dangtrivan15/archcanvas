import { expect, type Page } from '@playwright/test';
import { test } from './helpers/githubRoute';
import { waitForViewportToSettle } from './e2e-helpers';
import { openMemoryProject } from './helpers/memoryProject';
import { MAIN, boxOf, centre, containsOf, label, node, rootNodes, writeMain, type Box } from './helpers/zoneProject';

const FRAME = `apiVersion: v1
project: { name: Zones }
trustLevels: [public, private]
nodes:
  - { id: private-net, type: zone/network, displayName: Private network, trust: private, contains: [orders, billing] }
  - { id: orders, type: compute/service, displayName: Orders, position: { x: 0, y: 0 } }
  - { id: billing, type: compute/service, displayName: Billing, position: { x: 600, y: 360 } }
  - { id: lone, type: compute/service, displayName: Lone, position: { x: 1300, y: 0 } }
`;

/** One frame bigger than the screen once zoomed in: the viewport centre lies inside it, far from both members. */
const BIG = `apiVersion: v1
project: { name: Zones }
trustLevels: [public, private]
nodes:
  - { id: private-net, type: zone/network, displayName: Private network, trust: private, contains: [orders, billing] }
  - { id: orders, type: compute/service, displayName: Orders, position: { x: 0, y: 0 } }
  - { id: billing, type: compute/service, displayName: Billing, position: { x: 1600, y: 900 } }
`;

const ORIGINAL = ['private-net', 'orders', 'billing', 'lone'];
const dialog = (page: Page) => page.getByRole('alertdialog');
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const ids = async (page: Page) => (await rootNodes(page)).map((n) => n.id as string);
const createdIds = async (page: Page) => (await ids(page)).filter((id) => !ORIGINAL.includes(id));

async function open(page: Page, yaml: string): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { [MAIN]: yaml }, 'zones');
  await expect(label(page, 'private-net')).toBeVisible();
  await waitForViewportToSettle(page);
}

/** Drags Service from the Add Node overlay and drops it with the pointer at (x, y). */
async function dropService(page: Page, x: number, y: number): Promise<void> {
  const overlay = page.getByTestId('node-type-overlay');
  if (!(await overlay.isVisible())) await page.getByRole('button', { name: /Add Node/ }).click();
  const item = await page.getByTestId('node-type-item').filter({ hasText: 'Service' }).first().boundingBox();
  if (!item) throw new Error('no Service item in the overlay');
  await page.mouse.move(item.x + item.width / 2, item.y + item.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 10 });
  await page.mouse.up();
}

/** Adds a Service with `N`: the palette puts it at the viewport centre. */
async function pressN(page: Page): Promise<void> {
  await page.locator('.react-flow__pane').click();
  await page.keyboard.press('n');
  await page.getByRole('option', { name: /Service compute\/service/ }).click();
}

test('a palette drop inside a frame asks, and Add makes the node a member; one Undo removes both', async ({ page }) => {
  await open(page, FRAME);
  await page.getByRole('button', { name: /Add Node/ }).click();
  // The pinned overlay covers the canvas's left side, the frame's centre included: drop between the two.
  const overlay = (await page.getByTestId('node-type-overlay').boundingBox())!;
  const frame = await boxOf(page, 'private-net');
  await dropService(page, (overlay.x + overlay.width + frame.x + frame.width) / 2, centre(frame).y);

  // Orders, Billing and Lone are services too.
  await expect(dialog(page)).toHaveAccessibleName('Add “Service 4” to Private network?');
  await expect(dialog(page).getByTestId('zone-dialog-row')).toHaveText(['Service 4 → Private network · trust: private']);
  await dialog(page).getByRole('button', { name: 'Add to Private network' }).click();
  await expect.poll(() => createdIds(page)).toHaveLength(1);
  const [added] = await createdIds(page);
  expect(await containsOf(page, 'private-net')).toEqual(['orders', 'billing', added]);
  await expect(dialog(page)).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => ids(page)).toEqual(ORIGINAL);
  expect(await containsOf(page, 'private-net')).toEqual(['orders', 'billing']);
});

test('N zoomed into a frame bigger than the screen asks; Keep outside puts the node outside, selected and on screen', async ({ page }) => {
  await open(page, BIG);
  const zoomIn = page.getByTestId('main-canvas').getByRole('button', { name: 'Zoom In' });
  for (let i = 0; i < 4; i++) await zoomIn.click();
  await waitForViewportToSettle(page);

  await pressN(page);
  await expect(dialog(page)).toHaveAccessibleName('Add “Service 3” to Private network?');
  await dialog(page).getByRole('button', { name: 'Keep outside' }).click();
  await expect.poll(async () => (await ids(page)).length).toBe(4);
  await expect(dialog(page)).toHaveCount(0);
  await waitForViewportToSettle(page);

  const [added] = (await ids(page)).filter((id) => !['private-net', 'orders', 'billing'].includes(id));
  await expect(node(page, added).locator('.arch-node')).toHaveClass(/\bselected\b/);
  const box = await boxOf(page, added);
  expect(overlaps(box, await boxOf(page, 'private-net'))).toBe(false);
  const screen = (await page.getByTestId('main-canvas').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(screen.x);
  expect(box.y).toBeGreaterThanOrEqual(screen.y);
  expect(box.x + box.width).toBeLessThanOrEqual(screen.x + screen.width);
  expect(box.y + box.height).toBeLessThanOrEqual(screen.y + screen.height);
  expect(await containsOf(page, 'private-net')).toEqual(['orders', 'billing']);
});

test('duplicating a member asks once; Add makes the copy a member of the same zone', async ({ page }) => {
  await open(page, FRAME);
  await node(page, 'orders').click();
  await page.keyboard.press('ControlOrMeta+d');

  await expect(dialog(page)).toHaveCount(1);
  await dialog(page).getByRole('button', { name: 'Add to Private network' }).click();
  await expect.poll(() => createdIds(page)).toHaveLength(1);
  const [copy] = await createdIds(page);
  expect(await containsOf(page, 'private-net')).toEqual(['orders', 'billing', copy]);
});

test('pasting a copied zone with its members asks only about the zone; Keep outside moves it out whole', async ({ page }) => {
  await open(page, FRAME);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');

  const rows = dialog(page).getByTestId('zone-dialog-row');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Private network');
  await expect(rows).not.toContainText('Orders');
  await dialog(page).getByRole('button', { name: 'Keep outside' }).click();
  await expect.poll(() => createdIds(page)).toHaveLength(4);

  const nodes = await rootNodes(page);
  const copy = nodes.find((n) => n.type === 'zone/network' && n.id !== 'private-net')!;
  const members = nodes.filter((n) => (copy.contains as string[]).includes(n.id as string));
  expect(members.map((n) => n.displayName).sort()).toEqual(['Billing', 'Orders']);
  expect(members.every((n) => !ORIGINAL.includes(n.id as string))).toBe(true);
  expect(await containsOf(page, 'private-net')).toEqual(['orders', 'billing']);
  await expect(label(page, copy.id as string)).toBeVisible();
  await expect.poll(async () => overlaps(await boxOf(page, 'private-net'), await boxOf(page, copy.id as string))).toBe(false);
});

test('a drop outside every frame creates the node with no dialog', async ({ page }) => {
  await open(page, FRAME);
  const frame = await boxOf(page, 'private-net');
  const lone = await boxOf(page, 'lone');
  await dropService(page, (frame.x + frame.width + lone.x) / 2, centre(lone).y);

  await expect.poll(async () => (await rootNodes(page)).length).toBe(5);
  await expect(dialog(page)).toHaveCount(0);
  expect(await containsOf(page, 'private-net')).toEqual(['orders', 'billing']);
});

test('a disk reload while the create dialog is open closes it and creates nothing', async ({ page }) => {
  await open(page, BIG);
  await pressN(page);
  await expect(dialog(page)).toBeVisible();

  await writeMain(page, `${BIG}  - { id: cache, type: compute/service, displayName: Cache, position: { x: 2000, y: 0 } }\n`);
  await expect(dialog(page)).toBeHidden({ timeout: 6_000 });
  await expect.poll(() => ids(page)).toEqual(['private-net', 'orders', 'billing', 'cache']);
});
