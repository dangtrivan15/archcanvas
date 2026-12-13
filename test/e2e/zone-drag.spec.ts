import { expect, type Page } from '@playwright/test';
import { parse } from 'yaml';
import { test } from './helpers/githubRoute';
import { waitForViewportToSettle } from './e2e-helpers';
import {
  ZONES,
  boxOf,
  centre,
  containsOf,
  dirtyCount,
  drag,
  internalGap,
  label,
  node,
  openExtending,
  openZones,
  positionOf,
  readMain,
  rootNodes,
  save,
  translate,
  writeMain,
  zoneDialog,
  type Point,
} from './helpers/zoneProject';

const dropLooseInGap = async (page: Page) => drag(page, centre(await boxOf(page, 'loose')), await internalGap(page));
const alertDialogs = (page: Page) => page.getByRole('alertdialog');

test('a drop into a zone asks once; Move is one undo step; Redo re-applies it without asking', async ({ page }) => {
  await openZones(page);
  await dropLooseInGap(page);
  await expect(zoneDialog(page).getByTestId('zone-dialog-row')).toHaveText([
    'Loose: No zone → Internal · trust: none → internal',
  ]);
  await zoneDialog(page).getByRole('button', { name: 'Move' }).click();
  await expect.poll(() => containsOf(page, 'internal')).toEqual(['api', 'team', 'loose']);
  await expect(alertDialogs(page)).toHaveCount(0);
  const moved = await rootNodes(page);

  await page.keyboard.press('Meta+z');
  await expect.poll(() => containsOf(page, 'internal')).toEqual(['api', 'team']);
  expect(await positionOf(page, 'loose')).toEqual({ x: 0, y: 600 });
  expect(await dirtyCount(page)).toBe(0);

  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(() => rootNodes(page)).toEqual(moved);
  await expect(alertDialogs(page)).toHaveCount(0);
});

test('Cancel and Escape put the node back and leave the canvas clean', async ({ page }) => {
  await openZones(page);
  const start = await translate(page, 'loose');
  for (const close of ['Cancel', 'Escape'] as const) {
    await dropLooseInGap(page);
    await expect(zoneDialog(page)).toBeVisible();
    // Held where it was dropped while the dialog asks.
    expect(await translate(page, 'loose')).not.toEqual(start);
    if (close === 'Cancel') {
      await zoneDialog(page).getByRole('button', { name: 'Cancel' }).click();
    } else {
      // Radix drops Escape until one re-render after the dialog mounts; the page is idle only after it (export.spec.ts).
      await page.evaluate(() => new Promise((resolve) => requestIdleCallback(() => resolve(null))));
      await page.keyboard.press('Escape');
    }

    await expect(alertDialogs(page), close).toHaveCount(0);
    await expect.poll(() => translate(page, 'loose'), close).toEqual(start);
    expect(await dirtyCount(page), close).toBe(0);
    expect(await containsOf(page, 'internal'), close).toEqual(['api', 'team']);
  }
});

test('a multi-select drag gives one dialog', async ({ page }) => {
  await openZones(page);
  // A box round both, started in Public's bottom padding (its top band is the label). A modifier click
  // would depend on the host: ReactFlow reads the user agent, which the test device sets to Windows,
  // while ControlOrMeta follows the host.
  const web = await boxOf(page, 'web');
  const web2 = await boxOf(page, 'web2');
  await drag(page, { x: web2.x + web2.width + 8, y: web2.y + web2.height + 8 }, { x: web.x - 8, y: web.y - 8 });
  for (const id of ['web', 'web2']) await expect(node(page, id).locator('.arch-node')).toHaveClass(/\bselected\b/);
  const publicBox = await boxOf(page, 'public');
  const publicCorner = await translate(page, 'public');
  const internalBox = await boxOf(page, 'internal');
  const from = centre(await boxOf(page, 'web'));
  await drag(page, from, { x: (publicBox.x + publicBox.width + internalBox.x) / 2, y: from.y });

  await expect(alertDialogs(page)).toHaveCount(1);
  const rows = await zoneDialog(page).getByTestId('zone-dialog-row').allTextContents();
  expect(rows.sort()).toEqual([
    'Web 2: Public → No zone · trust: public → none',
    'Web: Public → No zone · trust: public → none',
  ]);
  await zoneDialog(page).getByRole('button', { name: 'Move' }).click();
  await expect.poll(async () => (await containsOf(page, 'public')) ?? []).toEqual([]);

  // Emptied, Public stays an empty frame at its old corner rather than jumping below everything.
  const near = (a: number, b: number) => Math.abs(a - b) < 2;
  await expect
    .poll(async () => {
      const now = await node(page, 'public').boundingBox();
      return !!now && near(now.x, publicBox.x) && near(now.y, publicBox.y) && now.height < publicBox.height;
    })
    .toBe(true);
  // Saved there with the move, so a save and reopen finds it in the same place.
  const stored = (await positionOf(page, 'public')) as Point | undefined;
  expect(stored).toBeDefined();
  expect(near(stored!.x, publicCorner.x) && near(stored!.y, publicCorner.y)).toBe(true);

  // One Undo restores membership, positions and the frame.
  await page.keyboard.press('Meta+z');
  await expect.poll(() => containsOf(page, 'public')).toEqual(['web', 'web2']);
  expect(await positionOf(page, 'web')).toEqual({ x: 0, y: 0 });
  expect(await positionOf(page, 'web2')).toEqual({ x: 0, y: 160 });
  expect(await positionOf(page, 'public')).toBeUndefined();
  await expect.poll(() => boxOf(page, 'public')).toEqual(publicBox);
  expect(await dirtyCount(page)).toBe(0);
});

test("deleting a zone's only member leaves its frame where it was", async ({ page }) => {
  await openZones(page);
  const before = await boxOf(page, 'team');
  await node(page, 'db').click();
  await expect(node(page, 'db').locator('.arch-node')).toHaveClass(/\bselected\b/);
  await page.keyboard.press('Delete');
  await expect(node(page, 'db')).toHaveCount(0);
  expect(await containsOf(page, 'team')).toEqual([]);

  await expect
    .poll(async () => {
      const now = await node(page, 'team').boundingBox();
      return !!now && Math.abs(now.x - before.x) < 2 && Math.abs(now.y - before.y) < 2;
    })
    .toBe(true);
  expect(await positionOf(page, 'team')).toBeUndefined();
});

test('nudging a member outward while it still overlaps its frame changes nothing', async ({ page }) => {
  await openZones(page);
  const frame = await boxOf(page, 'public');
  const web = await boxOf(page, 'web');
  const from = centre(web);
  // The centre leaves the frame through its left side; the right half of the node is still on it.
  await drag(page, from, { x: frame.x - web.width / 4, y: from.y });

  await expect.poll(() => dirtyCount(page)).toBe(1);
  await expect(alertDialogs(page)).toHaveCount(0);
  expect(await containsOf(page, 'public')).toEqual(['web', 'web2']);
  const now = await boxOf(page, 'web');
  expect(now.x + now.width).toBeGreaterThan(frame.x);
  expect(centre(now).x).toBeLessThan(frame.x);
});

test("a zone dragged so its centre lands on its own child's old spot just moves, members and all", async ({ page }) => {
  await openZones(page);
  const before = await boxOf(page, 'internal');
  const start = { api: (await positionOf(page, 'api')) as Point, db: (await positionOf(page, 'db')) as Point };
  const dbShown = await translate(page, 'db');
  const into = centre(await boxOf(page, 'team'));
  const from = centre((await label(page, 'internal').boundingBox())!);
  await drag(page, from, { x: from.x + into.x - centre(before).x, y: from.y + into.y - centre(before).y }, async () => {
    // The frame and its members really are on the move.
    expect(await boxOf(page, 'internal')).not.toEqual(before);
    expect(await translate(page, 'db')).not.toEqual(dbShown);
  });

  // Team travels with Internal, so where Team was is no drop target: no dialog, no snap back.
  await expect.poll(() => positionOf(page, 'api')).not.toEqual(start.api);
  await expect(alertDialogs(page)).toHaveCount(0);
  const api = (await positionOf(page, 'api')) as Point;
  const db = (await positionOf(page, 'db')) as Point;
  expect(api.y - start.api.y).toBeGreaterThan(100);
  expect(Math.abs(db.x - start.db.x - (api.x - start.api.x))).toBeLessThan(0.01);
  expect(Math.abs(db.y - start.db.y - (api.y - start.api.y))).toBeLessThan(0.01);
  expect(await containsOf(page, 'internal')).toEqual(['api', 'team']);
  expect(await containsOf(page, 'team')).toEqual(['db']);

  await page.keyboard.press('Meta+z');
  await expect.poll(() => positionOf(page, 'api')).toEqual(start.api);
  expect(await positionOf(page, 'db')).toEqual(start.db);
  await expect.poll(() => boxOf(page, 'internal')).toEqual(before);
  expect(await dirtyCount(page)).toBe(0);
});

test('in an extending project, Move appends to the base zone in the patch', async ({ page }) => {
  await openExtending(page);
  const api = await boxOf(page, 'api');
  const core = await boxOf(page, 'core');
  await drag(page, centre(await boxOf(page, 'cache')), {
    x: centre(api).x,
    y: (api.y + api.height + core.y + core.height) / 2,
  });

  await expect(zoneDialog(page).getByTestId('zone-dialog-row')).toHaveText([
    'Cache: No zone → Core · trust: none → internal',
  ]);
  await zoneDialog(page).getByRole('button', { name: 'Move' }).click();
  await expect.poll(() => containsOf(page, 'core')).toEqual({ append: ['cache'] });

  await save(page);
  const saved = parse(await readMain(page)) as { nodes: { id: string; contains?: unknown }[] };
  expect(saved.nodes.find((n) => n.id === 'core')?.contains).toEqual({ append: ['cache'] });
});

test('a drop into an empty zone, Move, then Undo: the empty frame is back where it is stored, and stays there', async ({ page }) => {
  const P = { x: 0, y: 330 };
  await openZones(page, `${ZONES}  - { id: vault, type: zone/vendor, displayName: Vault, position: { x: ${P.x}, y: ${P.y} } }\n`);
  await expect(label(page, 'vault')).toBeVisible();
  const before = await boxOf(page, 'vault');
  await drag(page, centre(await boxOf(page, 'loose')), centre(before));
  await expect(zoneDialog(page).getByTestId('zone-dialog-row')).toHaveText(['Loose: No zone → Vault']);
  await zoneDialog(page).getByRole('button', { name: 'Move' }).click();
  await expect.poll(() => containsOf(page, 'vault')).toEqual(['loose']);
  // Gone, closing animation included: until then the dialog's overlay takes the pointer.
  await expect(alertDialogs(page)).toHaveCount(0);
  // Drawn round Loose now, not at its stored spot.
  await expect.poll(() => boxOf(page, 'vault')).not.toEqual(before);

  await page.keyboard.press('Meta+z');
  await expect.poll(() => containsOf(page, 'vault')).toBeUndefined();
  await expect.poll(() => boxOf(page, 'vault')).toEqual(before);
  expect(await positionOf(page, 'vault')).toEqual(P);
  expect(await dirtyCount(page)).toBe(0);

  // The next write, elsewhere, leaves it where it is stored.
  const loose = centre(await boxOf(page, 'loose'));
  await drag(page, loose, { x: loose.x + 80, y: loose.y - 10 });
  await expect.poll(() => dirtyCount(page)).toBe(1);
  expect(await positionOf(page, 'vault')).toEqual(P);
  await expect.poll(() => boxOf(page, 'vault')).toEqual(before);
});

test('a drop into a zone on a read-only canvas asks nothing and puts the node back', async ({ page }) => {
  await openZones(page);
  const start = await translate(page, 'loose');
  await writeMain(page, 'nodes: [');
  await expect(page.getByRole('status').filter({ hasText: 'read-only' })).toBeVisible({ timeout: 6_000 });
  await waitForViewportToSettle(page);

  await dropLooseInGap(page);
  await expect.poll(() => translate(page, 'loose')).toEqual(start);
  await expect(alertDialogs(page)).toHaveCount(0);
  // The refused write says so, and a click dismisses it.
  const pill = page.getByTestId('write-error');
  await expect(pill).toHaveText('Not saved');
  await expect(pill).toHaveAttribute('title', 'This canvas is read-only.');
  await pill.click();
  await expect(pill).toBeHidden();
  expect(await dirtyCount(page)).toBe(0);
  expect(await containsOf(page, 'internal')).toEqual(['api', 'team']);
});

test('a disk write while the dialog is open closes it and writes nothing from the drop', async ({ page }) => {
  await openZones(page);
  const start = await translate(page, 'loose');
  await dropLooseInGap(page);
  await expect(zoneDialog(page)).toBeVisible();

  await writeMain(page, ZONES.replace('displayName: API,', 'displayName: API v2,'));
  await expect(zoneDialog(page)).toBeHidden({ timeout: 6_000 });
  await expect(node(page, 'api')).toContainText('API v2');
  await expect.poll(() => translate(page, 'loose')).toEqual(start);
  expect(await dirtyCount(page)).toBe(0);
  expect(await containsOf(page, 'internal')).toEqual(['api', 'team']);
});
