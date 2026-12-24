import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';
import { label } from './helpers/zoneProject';
import { canvasCommand } from './helpers/canvasCommand';

const MAIN = 'archcanvas/main.yaml';

// Both zones sit at a stale spot, and dmz draws an edge to its own member.
const FIXTURE = `apiVersion: v1
project: { name: Layout }
trustLevels: [public, internal]
nodes:
  - { id: dmz, type: zone/network, displayName: DMZ, trust: public, contains: [gw], position: { x: 0, y: 0 } }
  - { id: core, type: zone/network, displayName: Core, contains: [api, db], position: { x: 0, y: 0 } }
  - { id: gw, type: network/api-gateway, position: { x: 0, y: 0 } }
  - { id: api, type: compute/service, position: { x: 0, y: 400 } }
  - { id: db, type: data/database, position: { x: 400, y: 400 } }
  - { id: web, type: client/web-app, position: { x: 800, y: 0 } }
  - { id: worker, type: compute/worker, position: { x: 800, y: 400 } }
edges:
  - { from: { node: web }, to: { node: gw } }
  - { from: { node: gw }, to: { node: api } }
  - { from: { node: api }, to: { node: db } }
  - { from: { node: worker }, to: { node: db } }
  - { from: { node: dmz }, to: { node: gw } }
`;
const LEAVES = ['gw', 'api', 'db', 'web', 'worker'];
const ZONES: Record<string, string[]> = { dmz: ['gw'], core: ['api', 'db'] };

type Box = { x: number; y: number; width: number; height: number };

const rf = (page: Page, id: string) => page.getByTestId('main-canvas').locator(`.react-flow__node[data-id="${id}"]`);

/** A node's box in flow units, so a running fitView can't skew it: the wrapper's translate and its own size. */
const flowBox = (page: Page, id: string): Promise<Box> =>
  rf(page, id).evaluate((el) => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const h = el as HTMLElement;
    return { x: m.e, y: m.f, width: h.offsetWidth, height: h.offsetHeight };
  });

const boxes = async (page: Page, ids: string[]) =>
  Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await flowBox(page, id)] as const)));

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const within = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;

const dirtyCount = (page: Page) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().dirtyCanvases.size as number,
  );

const storedPosition = (page: Page, id: string) =>
  page.evaluate(
    (nid) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((window as any).__archcanvas_fileStore__.getState().getCanvas('__root__').data.nodes as any[])
        .find((n) => n.id === nid)?.position,
    id,
  );

test('Auto Layout lays each zone around its members, covers no non-member, and undoes in one step', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { [MAIN]: FIXTURE }, 'layout');
  for (const zone of Object.keys(ZONES)) await expect(label(page, zone)).toBeVisible();

  const before = await boxes(page, LEAVES);
  await canvasCommand(page, { type: 'auto-layout' });

  await expect
    .poll(async () => (await dirtyCount(page)) === 1 && (await flowBox(page, 'gw')).x !== before.gw.x)
    .toBe(true);
  await expect(page.getByTestId('layout-error')).toHaveCount(0);

  // Frames are redrawn from the members' new spots on the next render.
  await expect(async () => {
    const now = await boxes(page, [...LEAVES, ...Object.keys(ZONES)]);
    for (const [zone, members] of Object.entries(ZONES)) {
      for (const id of LEAVES) {
        if (members.includes(id)) expect(within(now[id], now[zone]), `${id} within ${zone}`).toBe(true);
        else expect(overlaps(now[id], now[zone]), `${id} outside ${zone}`).toBe(false);
      }
    }
    expect(overlaps(now.dmz, now.core), 'dmz and core apart').toBe(false);
    // The layout keeps them apart, not a screen-only push: every leaf is drawn where it is stored.
    for (const id of LEAVES) {
      const at = await storedPosition(page, id);
      expect(Math.abs(now[id].x - at.x) <= 1 && Math.abs(now[id].y - at.y) <= 1, `${id} drawn where stored`).toBe(true);
    }
  }).toPass();

  // A zone with members is drawn round them and never written.
  expect(await storedPosition(page, 'core')).toEqual({ x: 0, y: 0 });

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => dirtyCount(page)).toBe(0);
  await expect
    .poll(async () => {
      const now = await boxes(page, LEAVES);
      return LEAVES.filter((id) => Math.abs(now[id].x - before[id].x) > 1 || Math.abs(now[id].y - before[id].y) > 1);
    })
    .toEqual([]);
});
