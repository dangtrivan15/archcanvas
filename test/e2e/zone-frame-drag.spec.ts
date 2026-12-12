import { expect, type Page } from '@playwright/test';
import { test } from './helpers/githubRoute';
import {
  boxOf,
  centre,
  containsOf,
  dirtyCount,
  drag,
  internalGap,
  label,
  openExtending,
  openZones,
  positionOf,
  translate,
  zoneDialog,
  type Point,
} from './helpers/zoneProject';

const alertDialogs = (page: Page) => page.getByRole('alertdialog');
const viewport = (page: Page) => page.getByTestId('main-canvas').locator('.react-flow__viewport').first();
const zoom = (page: Page) => viewport(page).evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
const labelCentre = async (page: Page, zoneId: string) => centre((await label(page, zoneId).boundingBox())!);
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });

test('dragging a frame by its label moves every member, nested ones included; one Undo moves them all back', async ({ page }) => {
  await openZones(page);
  // The app's first write pins every auto-placed spot, the positionless zones' included (milestone 38).
  // A write elsewhere first leaves only what the frame drag itself writes.
  await page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__archcanvas_graphStore__.getState().updateNodePosition('__root__', 'loose', { x: 0, y: 640 }),
  );
  await expect.poll(() => positionOf(page, 'loose')).toEqual({ x: 0, y: 640 });
  const zones = { internal: await positionOf(page, 'internal'), team: await positionOf(page, 'team') };
  const api = (await positionOf(page, 'api')) as Point;
  const db = (await positionOf(page, 'db')) as Point;
  const shown = { db: await translate(page, 'db'), team: await translate(page, 'team') };
  const from = await labelCentre(page, 'internal');

  await drag(page, from, { x: from.x + 80, y: from.y + 120 }, async () => {
    // Members follow while the button is still down: a nested member, and the nested frame round it.
    expect(await translate(page, 'db')).not.toEqual(shown.db);
    expect(await translate(page, 'team')).not.toEqual(shown.team);
  });

  await expect.poll(() => positionOf(page, 'api')).not.toEqual(api);
  await expect(alertDialogs(page)).toHaveCount(0);
  const z = await zoom(page);
  const apiMoved = minus((await positionOf(page, 'api')) as Point, api);
  const dbMoved = minus((await positionOf(page, 'db')) as Point, db);
  expect(apiMoved.x).toBeCloseTo(80 / z, 0);
  expect(apiMoved.y).toBeCloseTo(120 / z, 0);
  expect(Math.abs(dbMoved.x - apiMoved.x)).toBeLessThan(0.01);
  expect(Math.abs(dbMoved.y - apiMoved.y)).toBeLessThan(0.01);
  // A zone is drawn round its members: its own position is never written.
  expect(await positionOf(page, 'internal')).toEqual(zones.internal);
  expect(await positionOf(page, 'team')).toEqual(zones.team);

  await page.keyboard.press('Meta+z');
  await expect.poll(() => positionOf(page, 'api')).toEqual(api);
  expect(await positionOf(page, 'db')).toEqual(db);
  // That one step was the whole drag and nothing before it.
  expect(await positionOf(page, 'loose')).toEqual({ x: 0, y: 640 });
});

test("pressing a frame's body or line starts no frame drag", async ({ page }) => {
  await openZones(page);
  const before = async () => ({
    api: await translate(page, 'api'),
    db: await translate(page, 'db'),
    internal: await boxOf(page, 'internal'),
  });
  const start = await before();
  const selection = page.getByTestId('main-canvas').locator('.react-flow__selection');

  // The body lets the press through to the canvas, which starts a box selection.
  const gap = await internalGap(page);
  await drag(page, gap, { x: gap.x + 60, y: gap.y }, async () => {
    await expect(selection).toBeVisible();
  });
  expect(await before()).toEqual(start);

  // The line takes the press (a connection can start on it), but it is not the drag handle. Below the
  // middle: the side's own connection handle sits there.
  const line = { x: start.internal.x + 1, y: start.internal.y + start.internal.height * 0.75 };
  await drag(page, line, { x: line.x + 60, y: line.y }, async () => {
    await expect(selection).toHaveCount(0);
  });
  expect(await before()).toEqual(start);
  expect(await dirtyCount(page)).toBe(0);
});

test("a frame with a base member can't be dragged and shows the not-allowed cursor", async ({ page }) => {
  await openExtending(page);
  await expect(label(page, 'core')).toHaveCSS('cursor', 'not-allowed');
  const core = await boxOf(page, 'core');
  const api = await translate(page, 'api');
  const transform = await viewport(page).evaluate((el) => (el as HTMLElement).style.transform);

  const from = await labelCentre(page, 'core');
  // Not even while the button is down: a drag that snapped back on release would pass the checks below.
  await drag(page, from, { x: from.x + 80, y: from.y }, async () => {
    expect(await boxOf(page, 'core')).toEqual(core);
    expect(await translate(page, 'api')).toEqual(api);
  });

  expect(await boxOf(page, 'core')).toEqual(core);
  expect(await translate(page, 'api')).toEqual(api);
  // Not even a pan.
  expect(await viewport(page).evaluate((el) => (el as HTMLElement).style.transform)).toBe(transform);
  expect(await dirtyCount(page)).toBe(0);
});

test('dropping a frame into another frame asks, and Move nests it', async ({ page }) => {
  await openZones(page);
  const db = await positionOf(page, 'db');
  const shown = { team: await boxOf(page, 'team'), db: await translate(page, 'db') };
  const by = minus(centre(await boxOf(page, 'public')), centre(shown.team));
  const from = await labelCentre(page, 'team');
  const dropTeamInPublic = () => drag(page, from, { x: from.x + by.x, y: from.y + by.y });

  // Cancel puts the frame and the members that followed it back.
  await dropTeamInPublic();
  await expect(zoneDialog(page)).toBeVisible();
  expect(await translate(page, 'db')).not.toEqual(shown.db);
  await zoneDialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(alertDialogs(page)).toHaveCount(0);
  await expect.poll(() => translate(page, 'db')).toEqual(shown.db);
  expect(await boxOf(page, 'team')).toEqual(shown.team);
  expect(await dirtyCount(page)).toBe(0);

  await dropTeamInPublic();
  await expect(zoneDialog(page).getByTestId('zone-dialog-row')).toHaveText([
    'Team: Internal → Public · trust: internal → public',
  ]);
  await zoneDialog(page).getByRole('button', { name: 'Move' }).click();
  await expect.poll(() => containsOf(page, 'public')).toEqual(['web', 'web2', 'team']);
  expect(await containsOf(page, 'internal')).toEqual(['api']);
  expect(await positionOf(page, 'db')).not.toEqual(db);
});
