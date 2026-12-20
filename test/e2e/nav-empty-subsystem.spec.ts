import { expect, type Page } from '@playwright/test';
import { REV, test } from './helpers/githubRoute';
import { openMemoryProject } from './helpers/memoryProject';
import { diveIntoSubsystem, gotoApp, waitForViewportToSettle } from './e2e-helpers';

const ROOT = `apiVersion: v1
project: { name: nested }
nodes:
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
// A far node: the root is framed well below 2x, so a jump to 2x is plain to see.
const WIDE_ROOT = `${ROOT}  - { id: far, type: compute/service, position: { x: 1400, y: 900 } }
`;
const PAY = `id: pay
type: compute/service
displayName: Payments
nodes: []
`;

// Parsed from the computed matrix: WebKit writes `translate(0px, 0px)` back as `translate(0px)`.
const transform = (page: Page) =>
  page.evaluate(() => {
    const viewport = document.querySelector('[data-testid="main-canvas"] .react-flow__viewport')!;
    const m = new DOMMatrix(getComputedStyle(viewport).transform);
    return { x: m.e, y: m.f, zoom: m.a };
  });

const goRoot = (page: Page) => page.locator('[data-testid="breadcrumb"]').getByText('Root').click();

test('adding the first node after re-entering an empty subsystem leaves the view alone', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { '.archcanvas/main.yaml': ROOT, '.archcanvas/pay.yaml': PAY }, 'nested');
  await waitForViewportToSettle(page);
  const rootBefore = await transform(page);

  await diveIntoSubsystem(page, 'Payments');
  await waitForViewportToSettle(page);
  await goRoot(page);
  await page.waitForTimeout(900);
  await waitForViewportToSettle(page);
  const rootAfter = await transform(page);
  expect(Math.abs(rootAfter.x - rootBefore.x)).toBeLessThan(1);
  expect(Math.abs(rootAfter.y - rootBefore.y)).toBeLessThan(1);
  expect(Math.abs(rootAfter.zoom - rootBefore.zoom)).toBeLessThan(0.01);

  await diveIntoSubsystem(page, 'Payments');
  await waitForViewportToSettle(page);

  // Pan the view by hand.
  const pane = page.locator('[data-testid="main-canvas"] .react-flow__pane');
  const box = (await pane.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 60);
  await page.mouse.wheel(0, 150);
  await waitForViewportToSettle(page);
  const panned = await transform(page);

  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const result = w.__archcanvas_graphStore__.getState().addNode('pay', { id: 'first', type: 'compute/service', position: { x: 0, y: 0 } });
    if (!result.ok) throw new Error('addNode failed: ' + JSON.stringify(result));
  });
  await expect(page.locator('[data-testid="main-canvas"] .react-flow__node[data-id="first"]')).toBeVisible();
  await page.waitForTimeout(1500);
  const after = await transform(page);
  expect(after).toEqual(panned);
});

const canvasNodes = (page: Page) => page.locator('[data-testid="main-canvas"] .react-flow__node');

/** Adds a service from the command palette, as a person does, and waits long enough for any fit to have run. */
async function addFirstNodeFromPalette(page: Page) {
  await page.keyboard.press('Meta+k');
  await page.getByRole('option', { name: /Service compute\/service/ }).click();
  await expect(canvasNodes(page)).toHaveCount(1);
  await page.waitForTimeout(1500);
}

async function openWide(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { '.archcanvas/main.yaml': WIDE_ROOT, '.archcanvas/pay.yaml': PAY }, 'nested');
  await waitForViewportToSettle(page);
  expect((await transform(page)).zoom).toBeLessThan(1);
}

const expectDefaultView = (view: { x: number; y: number; zoom: number }) => {
  expect(view.x).toBeCloseTo(0, 0);
  expect(view.y).toBeCloseTo(0, 0);
  expect(view.zoom).toBeCloseTo(1, 2);
};

test('adding the first node on a first visit to an empty subsystem leaves the view alone', async ({ page }) => {
  await openWide(page);
  await diveIntoSubsystem(page, 'Payments');
  await waitForViewportToSettle(page);
  const entered = await transform(page);
  expectDefaultView(entered);

  await addFirstNodeFromPalette(page);
  expect(await transform(page)).toEqual(entered);
});

test('double-click into an empty subsystem arrives at the default view and the first node leaves it alone', async ({ page }) => {
  await openWide(page);
  await canvasNodes(page).filter({ hasText: 'Payments' }).dblclick();
  await page.waitForTimeout(700);
  await waitForViewportToSettle(page);
  const entered = await transform(page);
  expectDefaultView(entered);

  await addFirstNodeFromPalette(page);
  expect(await transform(page)).toEqual(entered);
});

const fitsOnAnEmptyCanvas: [string, (page: Page) => Promise<void>][] = [
  ['Fit View', (page) => page.evaluate(() => void window.dispatchEvent(new Event('archcanvas:fit-view')))],
  ['Auto Layout', (page) => page.evaluate(() => void window.dispatchEvent(new Event('archcanvas:auto-layout')))],
  ["the canvas menu's Fit View", async (page) => {
    await page.locator('[data-testid="main-canvas"] .react-flow__pane').click({ button: 'right' });
    await page.getByText('Fit View', { exact: true }).click();
  }],
  ["the controls' Fit View", (page) => page.locator('[data-testid="main-canvas"] .react-flow__controls-fitview').click()],
];

for (const [name, fit] of fitsOnAnEmptyCanvas) {
  test(`${name} on an empty canvas does not fire on the first node`, async ({ page }) => {
    await gotoApp(page);
    await waitForViewportToSettle(page);
    const before = await transform(page);
    expectDefaultView(before);

    await fit(page);
    await page.waitForTimeout(800);
    expect(await transform(page)).toEqual(before);

    await addFirstNodeFromPalette(page);
    expect(await transform(page)).toEqual(before);
  });
}

// ---------------------------------------------------------------------------
// A project that extends another: its base loads after the project opens.
// ---------------------------------------------------------------------------

const BASE_ROOT = `apiVersion: v1
project: { name: base }
nodes:
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
const BASE_PAY = `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: a, type: compute/service, position: { x: 0, y: 0 } }
  - { id: b, type: compute/service, position: { x: 1400, y: 900 } }
`;
const extendingRoot = (entries: string) => `apiVersion: v1
extends: app
projects: { app: { git: https://github.com/fixtures/extends, rev: ${REV}, path: base } }
nodes:
${entries}`;

const baseStatus = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__archcanvas_baseStore__.getState().status as string);

/** Opens an extending project on `files`; its base stays loading until `settleBase`. */
async function openWithPendingBase(page: Page, files: Record<string, string>) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_baseStore__);
  await page.evaluate(
    ([root, pay]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const files = new Map([['.archcanvas/main.yaml', root], ['.archcanvas/pay.yaml', pay]]);
      const read = async (p: string) => {
        if (!files.has(p)) throw Object.assign(new Error('ENOENT ' + p), { code: 'ENOENT' });
        return files.get(p)!;
      };
      const baseFs = {
        getName: () => 'base',
        getPath: () => null,
        readFile: read,
        readFileBytes: async (p: string) => new TextEncoder().encode(await read(p)),
        writeFile: async () => {},
        exists: async (p: string) => p === '.archcanvas' || files.has(p),
        mkdir: async () => {},
        listFiles: async () => [...files.keys()],
        listFilesRecursive: async () => [...files.keys()],
        listEntries: async (dir: string) =>
          [...files.keys()].filter((k) => k.startsWith(dir + '/')).map((k) => ({ name: k.slice(dir.length + 1), type: 'file' as const })),
        stat: async (p: string) => ({ type: 'file' as const, size: (await read(p)).length, mtimeMs: 0 }),
        getRootHandle: () => ({ name: 'base' }),
      };
      let settle: (ok: boolean) => void = () => {};
      const settled = new Promise((resolve, reject) => {
        settle = (ok) => (ok ? resolve(baseFs) : reject(new Error('base unavailable')));
      });
      w.__settleBase__ = (ok: boolean) => settle(ok);
      w.__archcanvas_baseStore__.getState().setOpenerOverride(() => settled);
    },
    [BASE_ROOT, BASE_PAY] as const,
  );
  await openMemoryProject(page, files, 'local');
  await expect.poll(() => baseStatus(page)).toBe('loading');
}

async function settleBase(page: Page, ok: boolean) {
  await page.evaluate((v) => (window as unknown as { __settleBase__: (ok: boolean) => void }).__settleBase__(v), ok);
  await expect.poll(() => baseStatus(page)).toBe(ok ? 'ready' : 'failed');
  await page.waitForTimeout(1000);
  await waitForViewportToSettle(page);
}

// A subsystem only this project has (the base has no `ledger`): the base brings nothing to it.
const LEDGER = `id: ledger
type: compute/service
displayName: Ledger
nodes: []
`;
const ADDED_LEDGER_ROOT = extendingRoot(`  - { id: ledger, ref: ledger.yaml, add: true, position: { x: 0, y: 200 } }
  - { id: far, type: compute/service, add: true, position: { x: 1400, y: 900 } }
`);

for (const ok of [true, false]) {
  test(`an empty subsystem entered while the base loads: the first node leaves the view alone once the base ${ok ? 'arrives' : 'fails'}`, async ({ page }) => {
    await openWithPendingBase(page, { '.archcanvas/main.yaml': ADDED_LEDGER_ROOT, '.archcanvas/ledger.yaml': LEDGER });
    await expect(canvasNodes(page).filter({ hasText: 'Ledger' })).toBeVisible();
    await waitForViewportToSettle(page);
    await diveIntoSubsystem(page, 'Ledger');
    await waitForViewportToSettle(page);
    expect(await baseStatus(page)).toBe('loading');
    expectDefaultView(await transform(page));

    await settleBase(page, ok);
    const settled = await transform(page);
    await addFirstNodeFromPalette(page);
    expect(await transform(page)).toEqual(settled);
  });
}

test('a subsystem entered while the base loads is framed once the base brings its nodes', async ({ page }) => {
  // The patch entry names this project's (empty) patch file for the base's subsystem.
  await openWithPendingBase(page, {
    '.archcanvas/main.yaml': extendingRoot(`  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
  - { id: far, type: compute/service, add: true, position: { x: 1400, y: 900 } }
`),
    '.archcanvas/pay.yaml': 'nodes: []\n',
  });
  const pay = page.locator('[data-testid="main-canvas"] .react-flow__node[data-id="pay"]');
  await expect(pay).toBeVisible();
  await waitForViewportToSettle(page);
  await pay.getByText('pay', { exact: true }).dblclick();
  await page.waitForTimeout(700);
  await waitForViewportToSettle(page);
  expect(await baseStatus(page)).toBe('loading');
  await expect(canvasNodes(page)).toHaveCount(0);

  await settleBase(page, true);
  await expect(canvasNodes(page)).toHaveCount(2);
  const view = await transform(page);
  expect(view.zoom).toBeLessThan(1);
  const inside = await page.evaluate(() => {
    const cv = document.querySelector('[data-testid="main-canvas"]')!.getBoundingClientRect();
    return [...document.querySelectorAll('[data-testid="main-canvas"] .react-flow__node')].every((n) => {
      const b = n.getBoundingClientRect();
      return b.left >= cv.left && b.right <= cv.right && b.top >= cv.top && b.bottom <= cv.bottom;
    });
  });
  expect(inside).toBe(true);
});
