import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { canvasCommand } from './helpers/canvasCommand';

const MAIN = 'archcanvas/main.yaml';

const yaml = (ids: string[], edges: [string, string][] = []) =>
  `apiVersion: archcanvas/v1\nproject:\n  name: place\nnodes:\n${ids
    .map((id) => `  - id: ${id}\n    type: compute/service\n`)
    .join('')}` +
  (edges.length
    ? `edges:\n${edges.map(([f, t]) => `  - from:\n      node: ${f}\n    to:\n      node: ${t}\n`).join('')}`
    : '');

async function openFiles(page: Page, seed: Record<string, string>, firstId: string | null) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.evaluate(async (entries) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const files = new Map<string, string>(entries);
    const fs = {
      getName: () => 'disk',
      getPath: () => null,
      readFile: async (p: string) => {
        if (!files.has(p)) throw new Error('ENOENT ' + p);
        return files.get(p)!;
      },
      writeFile: async (p: string, c: string) => { files.set(p, c); },
      exists: async (p: string) => p === 'archcanvas' || files.has(p),
      mkdir: async () => {},
      listFiles: async () => [...files.keys()],
      stat: async (p: string) => ({ size: files.get(p)?.length ?? 0, mtimeMs: 0 }),
      deleteFile: async (p: string) => { files.delete(p); },
    };
    w.__files__ = files;
    const asSource = (f: { getName(): string }) => ({ kind: 'memory', fs: f, capabilities: { write: true, watch: true }, name: f.getName() });
    await w.__archcanvas_fileStore__.getState().openProject(asSource(fs));
  }, Object.entries(seed));
  if (firstId) await expect(page.locator(`.react-flow__node[data-id="${firstId}"]`)).toBeVisible();
  return errors;
}

const writeFile = (page: Page, path: string, content: string | null) =>
  page.evaluate(([p, c]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const files = (window as any).__files__ as Map<string, string>;
    if (c === null) files.delete(p!);
    else files.set(p!, c);
  }, [path, content] as const);

const readDisk = (page: Page, path: string) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (p) => (window as any).__files__.get(p) as string | undefined,
    path,
  );


const openProject = (page: Page, content: string, firstId: string | null) =>
  openFiles(page, { [MAIN]: content }, firstId);

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

const translate = async (page: Page, id: string) => {
  const t = await node(page, id).evaluate((el) => (el as HTMLElement).style.transform);
  const m = t.match(/translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/);
  if (!m) throw new Error(`no translate on ${id}: ${t}`);
  return { x: parseFloat(m[1]), y: parseFloat(m[2]) };
};

const translates = async (page: Page, ids: string[]) =>
  Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await translate(page, id)] as const)));

const dirtyCount = (page: Page) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().dirtyCanvases.size as number,
  );

const save = (page: Page) =>
  page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__archcanvas_fileStore__.getState().save(),
  );

const IDS = ['a', 'b', 'c'];
const EDGES: [string, string][] = [['a', 'b'], ['b', 'c']];
const SEED = yaml(IDS, EDGES);

const expectClose = (
  actual: Record<string, { x: number; y: number }>,
  expected: Record<string, { x: number; y: number }>,
) => {
  for (const id of Object.keys(expected)) {
    expect(Math.abs(actual[id].x - expected[id].x), `${id}.x`).toBeLessThanOrEqual(1);
    expect(Math.abs(actual[id].y - expected[id].y), `${id}.y`).toBeLessThanOrEqual(1);
  }
};

// The view fits itself after the first placement; a drag that starts mid-animation misses.
const settled = async (page: Page, id: string) => {
  let prev = '';
  await expect.poll(async () => {
    const cur = JSON.stringify(await node(page, id).boundingBox());
    const same = cur === prev;
    prev = cur;
    return same;
  }, { intervals: [250] }).toBe(true);
};

const drag = async (page: Page, id: string, dx: number, dy: number) => {
  await settled(page, id);
  const box = (await node(page, id).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 5 });
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
};

test('nodes without positions are drawn apart and the canvas stays clean', async ({ page }) => {
  await openProject(page, SEED, 'a');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  for (const id of IDS) await expect(node(page, id)).toBeVisible();

  const t = await translates(page, IDS);
  const keys = IDS.map((id) => `${t[id].x},${t[id].y}`);
  expect(new Set(keys).size).toBe(3);

  expect(await dirtyCount(page)).toBe(0);
  expect(await readDisk(page, MAIN)).toBe(SEED);
});

test('dragging one node saves every position', async ({ page }) => {
  await openProject(page, SEED, 'a');
  await drag(page, 'a', 60, 40);
  await expect.poll(() => dirtyCount(page)).toBe(1);
  await save(page);
  const disk = (await readDisk(page, MAIN))!;
  expect(disk.match(/position:/g)).toHaveLength(3);
});

test('undo after the drag returns to the auto-placed picture', async ({ page }) => {
  await openProject(page, SEED, 'a');
  const before = await translates(page, IDS);
  await drag(page, 'a', 60, 40);
  await expect.poll(() => dirtyCount(page)).toBe(1);

  await page.keyboard.press('Meta+z');
  await expect.poll(() => dirtyCount(page)).toBe(0);
  await expect.poll(async () => {
    const now = await translates(page, IDS);
    return IDS.every((id) => Math.abs(now[id].x - before[id].x) <= 1 && Math.abs(now[id].y - before[id].y) <= 1);
  }).toBe(true);
});

test('Auto Layout on an auto-placed canvas moves nothing and saves every position', async ({ page }) => {
  await openProject(page, SEED, 'a');
  const before = await translates(page, IDS);

  await canvasCommand(page, { type: 'auto-layout' });
  await expect.poll(() => dirtyCount(page)).toBe(1);
  expectClose(await translates(page, IDS), before);

  await page.keyboard.press('Meta+z');
  await expect.poll(() => dirtyCount(page)).toBe(0);
  expectClose(await translates(page, IDS), before);

  await page.keyboard.press('Meta+Shift+z');
  await expect.poll(() => dirtyCount(page)).toBe(1);
  await save(page);
  expect(((await readDisk(page, MAIN))!.match(/position:/g) ?? []).length).toBe(3);
});

const viewportTransform = (page: Page) =>
  page.locator('.react-flow__viewport').evaluate((el) => (el as HTMLElement).style.transform);

test('an empty canvas fills from disk and the nodes are in view', async ({ page }) => {
  await openFiles(page, { [MAIN]: `apiVersion: archcanvas/v1\nproject:\n  name: place\nnodes: []\n` }, null);
  await page.getByRole('button', { name: /Blank Canvas/ }).click();
  await expect(page.locator('.react-flow')).toBeVisible();
  const before = await viewportTransform(page);

  // A chain this long is wider than the canvas at zoom 1 (and fits within the minimum zoom), so only a fit can bring it into view.
  const ids = Array.from({ length: 4 }, (_, i) => `n${i + 1}`);
  const chain = ids.slice(1).map((id, i): [string, string] => [ids[i], id]);
  await writeFile(page, MAIN, yaml(ids, chain));
  await expect(page.locator('.react-flow__node')).toHaveCount(ids.length);

  const flow = (await page.locator('.react-flow').first().boundingBox())!;
  await expect.poll(async () => {
    for (const id of ids) {
      const b = await node(page, id).boundingBox();
      if (!b) return false;
      if (b.x < flow.x || b.y < flow.y || b.x + b.width > flow.x + flow.width || b.y + b.height > flow.y + flow.height) return false;
    }
    return true;
  }).toBe(true);
  expect(await viewportTransform(page)).not.toBe(before);
});

test('an agent edit re-places an unarranged canvas', async ({ page }) => {
  // b and c share a layer until the new edge b -> c pushes c one layer to the right.
  const seed = yaml(IDS, [['a', 'b'], ['a', 'c']]);
  await openProject(page, seed, 'a');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  const before = await translates(page, IDS);
  expect(before.b.x).toBe(before.c.x);

  await writeFile(page, MAIN, yaml(IDS, [['a', 'b'], ['a', 'c'], ['b', 'c']]));
  await expect.poll(() => page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (window as any).__archcanvas_fileStore__.getState().getCanvas('__root__')?.data.edges?.length as number,
  )).toBe(3);
  await expect(page.locator('.react-flow__node')).toHaveCount(3);

  await expect.poll(async () => (await translates(page, IDS)).c.x).not.toBe(before.c.x);
  const after = await translates(page, IDS);
  expect(new Set(IDS.map((id) => `${after[id].x},${after[id].y}`)).size).toBe(3);
  expect(after.c.x).toBeGreaterThan(after.b.x);

  // The reload applied (no conflict was raised, which would have kept the old edges) and the canvas is clean.
  expect(await dirtyCount(page)).toBe(0);
});

// core lists api and db, and cache too when `extra`; only core and cache have no position.
const ZONED = (extra: boolean) => `apiVersion: archcanvas/v1
project:
  name: place
nodes:
  - { id: core, type: zone/network, displayName: Core, contains: [api, db${extra ? ', cache' : ''}] }
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
  - { id: db, type: data/database, position: { x: 300, y: 0 } }
  - { id: web, type: client/web-app, position: { x: 0, y: 300 } }
${extra ? '  - { id: cache, type: data/cache }\n' : ''}`;

type Box = { x: number; y: number; width: number; height: number };

/** A node's box in flow units, so a running fitView can't skew it: the wrapper's translate and its own size. */
const flowBox = (page: Page, id: string): Promise<Box> =>
  page.getByTestId('main-canvas').locator(`.react-flow__node[data-id="${id}"]`).evaluate((el) => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const h = el as HTMLElement;
    return { x: m.e, y: m.f, width: h.offsetWidth, height: h.offsetHeight };
  });

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const within = (a: Box, b: Box) =>
  a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;

test('an agent adds a positionless node to a zone: it is drawn inside the frame and the canvas stays clean', async ({ page }) => {
  await openProject(page, ZONED(false), 'api');
  await writeFile(page, MAIN, ZONED(true));
  await expect(node(page, 'cache')).toBeVisible();

  await expect.poll(async () => within(await flowBox(page, 'cache'), await flowBox(page, 'core'))).toBe(true);
  const [cache, db, web, core] = await Promise.all(['cache', 'db', 'web', 'core'].map((id) => flowBox(page, id)));
  // Beside the zone, not in the block below everything at x = 0.
  expect(cache.x).toBeGreaterThanOrEqual(db.x + db.width);
  expect(overlaps(web, core)).toBe(false);

  expect(await dirtyCount(page)).toBe(0);
  expect(await readDisk(page, MAIN)).toBe(ZONED(true));
});
