import { expect, type Locator, type Page } from '@playwright/test';
import { parse, stringify } from 'yaml';
import { STACK_TYPE } from '../helpers/stackTypes';
import { waitForViewportToSettle } from './e2e-helpers';
import { test } from './helpers/githubRoute';
import { openMemoryProject } from './helpers/memoryProject';
import { routeOfflineRegistry } from './helpers/offlineRegistry';
import { screenMatrix } from './helpers/svgScreen';
import {
  BASE_ZONES,
  LOCAL_ZONES,
  MAIN,
  boxOf,
  centre,
  dirtyCount,
  drag,
  label,
  node,
  openExtending,
  readMain,
  save,
  translate,
  zoneDialog,
  type Point,
} from './helpers/zoneProject';

/**
 * A box dropped on a stack becomes one of its jobs, an arrow drawn onto a job's group names the
 * job, a group dragged out onto the canvas becomes a box again, and Undo takes that back.
 */

const STACK_FILE = 'archcanvas/nodedefs/server.yaml';

const PROJECT = `apiVersion: v1
project: { name: Stack jobs }
trustLevels: [internal]
nodes:
  - { id: svc, type: compute/service, position: { x: 0, y: 0 } }
  - { id: search, type: compute/service, position: { x: 0, y: 260 } }
  - { id: orders-db, type: data/database, position: { x: 780, y: 0 } }
  - { id: embeddings, type: ai/vector-store, position: { x: 780, y: 260 } }
  - id: pg
    type: test-stack/server
    position: { x: 390, y: 130 }
    jobs: [{ type: data/database, name: database }]
  - { id: vpc, type: zone/network, displayName: VPC, trust: internal, contains: [pg] }
edges:
  - { from: { node: svc }, to: { node: orders-db } }
  - { from: { node: search }, to: { node: embeddings } }
`;

interface End { node: string; job?: string; port?: string }
interface Saved {
  nodes: { id: string; jobs?: { name: string }[]; contains?: unknown }[];
  edges?: { from: End; to: End }[];
}

/** Saves the project and reads its main file back. */
async function saved(page: Page): Promise<Saved> {
  await save(page);
  return parse(await readMain(page)) as Saved;
}

const entry = (s: Saved, id: string) => s.nodes.find((n) => n.id === id);
const jobNames = (s: Saved, id: string) => entry(s, id)?.jobs?.map((j) => j.name);
const edgesFrom = (s: Saved, id: string) => (s.edges ?? []).filter((e) => e.from.node === id);

const jobDialog = (page: Page) => page.getByRole('alertdialog');
const groups = (page: Page, id: string) => node(page, id).getByTestId('job-group');
const group = (page: Page, id: string, job: string) => node(page, id).locator(`[data-testid="job-group"][data-job="${job}"]`);

const middle = async (target: Locator): Promise<Point> => {
  const box = await target.boundingBox();
  if (!box) throw new Error('not drawn');
  return centre(box);
};

/** Presses the job dialog's `button` and waits until it's gone: its fading overlay takes the pointer until then. */
async function confirm(page: Page, button: string) {
  await jobDialog(page).getByRole('button', { name: button }).click();
  await expect(jobDialog(page)).toHaveCount(0);
}

/** Waits until `id` is drawn with its type, not as an unknown one: job gestures wait for the types. */
async function drawnWithType(page: Page, id: string) {
  await expect(node(page, id).locator('.arch-node')).toBeVisible();
  await expect(node(page, id).locator('.arch-node')).not.toHaveClass(/\bunknown-type\b/);
}

test.describe('merge, draw, split and undo on one stack', () => {
  test.describe.configure({ mode: 'serial' });

  let page: Page;
  // Where `embeddings` was drawn before it was merged: empty canvas once it's gone.
  let emptySpot: Point;

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    // Not a test's own page, so the fixture that routes the registry doesn't reach it.
    await routeOfflineRegistry(page);
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { [STACK_FILE]: stringify(STACK_TYPE), [MAIN]: PROJECT }, 'stack-jobs');
    await drawnWithType(page, 'pg');
    await expect(label(page, 'vpc')).toBeVisible();
    await waitForViewportToSettle(page);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('a box dropped on the stack replaces its unused job, and no zone is asked about', async () => {
    await drag(page, centre(await boxOf(page, 'orders-db')), centre(await boxOf(page, 'pg')));

    await expect(jobDialog(page)).toHaveCount(1);
    await expect(zoneDialog(page)).toHaveCount(0);
    await expect(jobDialog(page).getByTestId('job-dialog-note')).toHaveText(["Replaces the unused job 'database'."]);
    await expect(jobDialog(page).getByLabel('Job name')).toHaveValue('orders-db');
    await confirm(page, 'Merge');

    await expect(node(page, 'orders-db')).toHaveCount(0);
    // The box was selected by its drag; it's gone, so nothing is selected.
    await expect(page.getByTestId('selection-count')).toHaveCount(0);
    await expect(page.locator('[data-testid="job-group"]')).toHaveCount(0);
    await expect(zoneDialog(page)).toHaveCount(0);

    const s = await saved(page);
    expect(jobNames(s, 'pg')).toEqual(['orders-db']);
    expect(edgesFrom(s, 'svc')).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } }]);
    expect(entry(s, 'orders-db')).toBeUndefined();
    expect(entry(s, 'vpc')?.contains).toEqual(['pg']);
  });

  test('a second box makes a second job, and the stack draws a group for each', async () => {
    const embeddings = await boxOf(page, 'embeddings');
    emptySpot = centre(embeddings);
    await drag(page, emptySpot, centre(await boxOf(page, 'pg')));

    await expect(jobDialog(page).getByLabel('Job name')).toHaveValue('embeddings');
    await expect(jobDialog(page).getByTestId('job-dialog-note')).toHaveCount(0);
    await confirm(page, 'Merge');

    await expect(groups(page, 'pg')).toHaveCount(2);
    await expect(group(page, 'pg', 'orders-db')).toBeVisible();
    await expect(group(page, 'pg', 'embeddings')).toBeVisible();
    await waitForViewportToSettle(page);
    if (process.env.STACK_JOBS_SHOT) await node(page, 'pg').screenshot({ path: process.env.STACK_JOBS_SHOT });

    const s = await saved(page);
    expect(jobNames(s, 'pg')).toEqual(['orders-db', 'embeddings']);
    expect(edgesFrom(s, 'svc')).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } }]);
    expect(edgesFrom(s, 'search')).toEqual([{ from: { node: 'search' }, to: { node: 'pg', job: 'embeddings' } }]);
  });

  test("an arrow drawn onto a job's group names the job, and no port", async () => {
    const from = await middle(node(page, 'svc').locator('.react-flow__handle.source[data-handleid="http-out"]'));
    const to = await middle(node(page, 'pg').locator('.react-flow__handle.target[data-handleid^="job:embeddings"]').first());
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();

    await expect.poll(() => dirtyCount(page)).toBe(1);
    const s = await saved(page);
    expect(edgesFrom(s, 'svc')).toEqual([
      { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } },
      { from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } },
    ]);
  });

  test("an arrow drawn from the stack's own port saves the port and no job, and leaves from that port's dot", async () => {
    const own = node(page, 'pg').locator('.react-flow__handle.source[data-handleid="backup-out"]');
    const from = await middle(own);
    const to = await middle(node(page, 'search').locator('.react-flow__handle.target[data-handleid="http-in"]'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();

    await expect.poll(() => dirtyCount(page)).toBe(1);
    const s = await saved(page);
    expect(edgesFrom(s, 'pg')).toEqual([{ from: { node: 'pg', port: 'backup-out' }, to: { node: 'search' } }]);

    // The arrow starts on the outer side of the own dot, not of a group's.
    const ends = await page.evaluate(
      ([id, screenMatrixOf]) => {
        const edge = document.querySelector(`.react-flow__edge[data-id="${id}"]`)!;
        const path = edge.querySelector('path.react-flow__edge-path') as SVGPathElement;
        const p = path.getPointAtLength(0);
        const start = new DOMPoint(p.x, p.y).matrixTransform(screenMatrixOf(path));
        const side = (h: Element) => {
          const r = h.getBoundingClientRect();
          return [r.right, r.top + r.height / 2];
        };
        const pg = '.react-flow__node[data-id="pg"]';
        return {
          start: [start.x, start.y],
          own: side(document.querySelector(`${pg} .react-flow__handle.source[data-handleid="backup-out"]`)!),
          groups: [...document.querySelectorAll(`${pg} [data-testid="job-group"] .react-flow__handle.source`)].map(side),
        };
      },
      ['pg#backup-out→search', await screenMatrix(page)] as const,
    );
    for (const k of [0, 1]) expect(Math.abs(ends.start[k] - ends.own[k])).toBeLessThanOrEqual(0.5);
    expect(ends.groups).toHaveLength(2);
    for (const g of ends.groups) expect(Math.abs(ends.start[1] - g[1])).toBeGreaterThan(8);
  });

  test("a group dragged onto the empty canvas becomes its own node outside the stack's zone", async () => {
    const handle = group(page, 'pg', 'embeddings').getByTestId('job-group-label');
    await drag(page, await middle(handle), emptySpot);

    await expect(jobDialog(page).getByLabel('Node id')).toHaveValue('embeddings');
    await expect(jobDialog(page).getByTestId('job-dialog-note')).toHaveText(["Outside all zones."]);
    await confirm(page, 'Split');
    await expect(node(page, 'embeddings')).toBeVisible();
    await expect(groups(page, 'pg')).toHaveCount(0);

    const s = await saved(page);
    expect(edgesFrom(s, 'search')).toEqual([{ from: { node: 'search' }, to: { node: 'embeddings' } }]);
    expect(edgesFrom(s, 'svc')).toEqual([
      { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } },
      { from: { node: 'svc' }, to: { node: 'embeddings' } },
    ]);
    expect(jobNames(s, 'pg')).toEqual(['orders-db']);
    expect(entry(s, 'vpc')?.contains).toEqual(['pg']);
  });

  test('Undo takes the split back in one step', async () => {
    await page.keyboard.press('ControlOrMeta+z');
    await expect(groups(page, 'pg')).toHaveCount(2);
    await expect(node(page, 'embeddings')).toHaveCount(0);
  });
});

test("a box dropped on a stack from the base asks nothing, says why, and goes back", async ({ page }) => {
  const base = `${BASE_ZONES}  - id: pg
    type: test-stack/server
    position: { x: 400, y: 0 }
    jobs: [{ type: data/database, name: database }]
`;
  const local = `${LOCAL_ZONES}  - { id: orders-db, type: data/database, add: true, position: { x: 400, y: 400 } }\n`;
  await openExtending(page, local, base, { [STACK_FILE]: stringify(STACK_TYPE) });
  await drawnWithType(page, 'pg');
  await waitForViewportToSettle(page);
  const start = await translate(page, 'orders-db');

  await drag(page, centre(await boxOf(page, 'orders-db')), centre(await boxOf(page, 'pg')));

  const pill = page.getByTestId('write-error');
  await expect(pill).toHaveText('Not saved');
  await expect(pill).toHaveAttribute('title', "'pg' comes from the base project, so its jobs can't be changed here.");
  await expect(jobDialog(page)).toHaveCount(0);
  await expect.poll(() => translate(page, 'orders-db')).toEqual(start);
  expect(await dirtyCount(page)).toBe(0);
});

test('a sole job can be split by keyboard beside its source, then merged and moved from the panel', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  const main = PROJECT.replace('edges:', '  - { id: pg2, type: test-stack/server, position: { x: 390, y: 400 } }\nedges:');
  await openMemoryProject(page, { [STACK_FILE]: stringify(STACK_TYPE), [MAIN]: main });
  await drawnWithType(page, 'pg');
  await waitForViewportToSettle(page);
  await node(page, 'pg').click();
  const split = page.getByRole('button', { name: 'Make its own node' });
  await split.press('Enter');
  await expect(jobDialog(page).getByTestId('job-dialog-note')).toHaveText(["Joins zone 'VPC'."]);
  await page.keyboard.press('Escape');
  await expect(jobDialog(page)).toHaveCount(0);
  await expect(node(page, 'database')).toHaveCount(0);
  await split.press('Enter');
  await jobDialog(page).getByLabel('Node id').press('Enter');
  await expect(jobDialog(page)).toHaveCount(0);
  await expect(node(page, 'database')).toBeVisible();
  expect(entry(await saved(page), 'vpc')?.contains).toEqual(['pg', 'database']);
  await node(page, 'database').click();
  await page.getByRole('combobox', { name: 'Make it a job of…' }).selectOption('pg');
  await confirm(page, 'Merge');
  await node(page, 'pg').click();
  await page.getByRole('combobox', { name: 'Move to… (database)' }).selectOption('pg2');
  await confirm(page, 'Move');
  expect(jobNames(await saved(page), 'pg2')).toEqual(['database']);
});

for (const shape of ['cylinder', 'hexagon', 'cloud'] as const) {
  test(`${shape} places every job handle on its outline`, async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    const main = PROJECT.replace('name: database }]', 'name: database }, { type: ai/vector-store, name: vectors }]');
    const type = { ...STACK_TYPE, metadata: { ...STACK_TYPE.metadata, shape, icon: 'PostgreSQL' } };
    await openMemoryProject(page, { [STACK_FILE]: stringify(type), [MAIN]: main });
    await drawnWithType(page, 'pg');
    await waitForViewportToSettle(page);
    const server = node(page, 'pg').locator('.arch-node');
    await expect(server.locator('.arch-node-header img')).toBeVisible();
    const gaps = await server.evaluate((root, shape) => {
      const r = root.getBoundingClientRect();
      const scale = r.width / (root as HTMLElement).offsetWidth;
      return Array.from(root.querySelectorAll('.react-flow__handle'), (handle) => {
        const b = handle.getBoundingClientRect();
        const y = (b.top + b.height / 2 - r.top) / scale;
        const h = r.height / scale;
        const x = b.left + b.width / 2;
        const inset = Math.min(x - r.left, r.right - x) / scale;
        const radius = Math.min(50, h / 2);
        const dy = Math.max(0, radius - Math.min(y, h - y));
        const target = shape === 'hexagon' ? 21 * Math.abs(1 - 2 * y / h)
          : shape === 'cloud' ? radius - Math.sqrt(radius ** 2 - dy ** 2) : 0;
        return Math.abs(inset - target);
      });
    }, shape);
    expect(gaps.length).toBeGreaterThan(4);
    expect(Math.max(...gaps)).toBeLessThan(1);
  });
}
