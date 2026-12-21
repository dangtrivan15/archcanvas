import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';

const yaml = (ids: string[]) =>
  `apiVersion: archcanvas/v1\nproject:\n  name: disk\nnodes:\n${ids
    .map((id) => `  - id: ${id}\n    type: compute/service\n`)
    .join('')}`;

const WATCH_BANNER = 'This file changed on disk, and you have unsaved changes.';
const SAVE_BANNER = 'Saving would overwrite it.';

const MAIN = 'archcanvas/main.yaml';

async function openFiles(page: Page, seed: Record<string, string>, firstId: string) {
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
  await expect(page.locator(`.react-flow__node[data-id="${firstId}"]`)).toBeVisible();
  return errors;
}

const openProject = (page: Page, ids: string[]) => openFiles(page, { [MAIN]: yaml(ids) }, ids[0]);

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

const canvasName = (page: Page, id: string) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (c) => (window as any).__archcanvas_fileStore__.getState().getCanvas(c)?.data.displayName as string | undefined,
    id,
  );

/** A root with one inline node `api` and a subsystem `svc` in `svc.yaml`. */
const SUB = 'archcanvas/svc.yaml';
const rootWithSub = `apiVersion: archcanvas/v1\nproject:\n  name: disk\nnodes:\n  - id: api\n    type: compute/service\n  - id: svc\n    ref: svc.yaml\n`;
const subYaml = (name: string) =>
  `id: svc\ntype: compute/service\ndisplayName: ${name}\nnodes:\n  - id: inner\n    type: compute/service\n`;
const openWithSub = (page: Page) => openFiles(page, { [MAIN]: rootWithSub, [SUB]: subYaml('Original') }, 'api');

const writeDisk = (page: Page, content: string) => writeFile(page, MAIN, content);

const addNode = async (page: Page) => {
  await page.keyboard.press('Meta+k');
  await page.getByRole('option', { name: /Service compute\/service/ }).click();
};

const save = (page: Page) =>
  page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__archcanvas_fileStore__.getState().save(),
  );

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const banner = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });

test('a clean canvas reloads within one poll', async ({ page }) => {
  await openProject(page, ['api']);
  await writeDisk(page, yaml(['api', 'cache']));
  await expect(node(page, 'cache')).toBeVisible({ timeout: 6000 });
  await page.keyboard.press('Meta+z');
  await expect(node(page, 'cache')).toHaveCount(0);
});

test('with unsaved edits, Load from disk takes the disk version', async ({ page }) => {
  await openProject(page, ['api']);
  await addNode(page);
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await writeDisk(page, yaml(['api', 'disk-node']));
  await expect(banner(page, WATCH_BANNER)).toBeVisible({ timeout: 6000 });
  await page.getByRole('button', { name: 'Load from disk' }).click();
  await expect(node(page, 'disk-node')).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(banner(page, WATCH_BANNER)).toHaveCount(0);
});

test('with unsaved edits, Keep mine then Save keeps the app version', async ({ page }) => {
  await openProject(page, ['api']);
  await addNode(page);
  const mine = await page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__archcanvas_fileStore__
      .getState()
      .getCanvas('__root__')
      .data.nodes.map((n: { id: string }) => n.id)
      .find((id: string) => id !== 'api'),
  );
  await writeDisk(page, yaml(['api', 'disk-node']));
  await expect(banner(page, WATCH_BANNER)).toBeVisible({ timeout: 6000 });
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await expect(banner(page, WATCH_BANNER)).toHaveCount(0);
  await save(page);
  const written = await page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__files__.get('archcanvas/main.yaml') as string,
  );
  expect(written).toContain(mine);
  expect(written).not.toContain('disk-node');
});

test('saving over a newer disk version asks before overwriting', async ({ page }) => {
  await openProject(page, ['api']);
  await addNode(page);
  const mine = await page.evaluate(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__archcanvas_fileStore__
      .getState()
      .getCanvas('__root__')
      .data.nodes.map((n: { id: string }) => n.id)
      .find((id: string) => id !== 'api'),
  );
  await writeDisk(page, yaml(['api', 'disk-node']));
  await save(page);
  await expect(banner(page, SAVE_BANNER)).toBeVisible();
  await page.getByRole('button', { name: 'Overwrite' }).click();
  await expect
    .poll(() =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      page.evaluate(() => (window as any).__files__.get('archcanvas/main.yaml') as string),
    )
    .toContain(mine);
});

test('a broken file makes the canvas read-only', async ({ page }) => {
  await openProject(page, ['api']);
  await writeDisk(page, 'nodes: [');
  await expect(banner(page, 'read-only')).toBeVisible({ timeout: 6000 });
  const rejected = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const r = w.__archcanvas_graphStore__
      .getState()
      .addNode('__root__', { id: 'blocked', type: 'compute/service' });
    return r.ok === false ? r.error.code : 'accepted';
  });
  expect(rejected).toBe('CANVAS_READ_ONLY');
  await addNode(page);
  await expect
    .poll(() => page.locator('.react-flow__node').count(), { timeout: 2000 })
    .toBe(1);
  await page.waitForTimeout(500);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
});

test('a reload that removes the selected node does not crash', async ({ page }) => {
  const errors = await openProject(page, ['api', 'db']);
  await node(page, 'db').dispatchEvent('click');
  const detail = page.getByRole('heading', { name: 'db', exact: true });
  await expect(detail).toBeVisible();
  await writeDisk(page, yaml(['api']));
  await expect(node(page, 'db')).toHaveCount(0, { timeout: 6000 });
  await expect(node(page, 'api')).toBeVisible();
  expect(errors).toEqual([]);
  await expect(detail).toHaveCount(0);
});

test("undo after a background reload of another canvas leaves that canvas's file alone", async ({ page }) => {
  await openWithSub(page);
  await addNode(page);
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await writeFile(page, SUB, subYaml('Agent'));
  await expect.poll(() => canvasName(page, 'svc'), { timeout: 6000 }).toBe('Agent');
  await page.keyboard.press('Meta+z');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await save(page);
  expect(await readDisk(page, SUB)).toBe(subYaml('Agent'));
  expect(await canvasName(page, 'svc')).toBe('Agent');
});

test('Compare then Load from disk leaves no overlay and draws the disk node once', async ({ page }) => {
  await openProject(page, ['api']);
  await addNode(page);
  await writeDisk(page, yaml(['api', 'disk-node']));
  await expect(banner(page, WATCH_BANNER)).toBeVisible({ timeout: 6000 });
  await page.getByRole('button', { name: 'Compare' }).click();
  await expect(page.getByTestId('diff-indicator')).toContainText('vs disk');
  await expect(node(page, 'disk-node')).toHaveCount(1);
  await page.getByRole('button', { name: 'Load from disk' }).click();
  await expect(banner(page, WATCH_BANNER)).toHaveCount(0);
  await expect(page.getByTestId('diff-indicator')).toHaveCount(0);
  await expect(node(page, 'disk-node')).toHaveCount(1);
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

const notice = (page: Page) => page.getByRole('status').filter({ hasText: 'cannot be loaded' });

test("deleting the open subsystem's file says why it is unavailable; Go to parent returns", async ({ page }) => {
  const errors = await openWithSub(page);
  await node(page, 'svc').dblclick();
  await expect(node(page, 'inner')).toBeVisible();
  await writeFile(page, SUB, null);
  await expect(notice(page)).toContainText(
    "archcanvas/svc.yaml cannot be loaded: Failed to load ref 'svc.yaml': not found.",
    { timeout: 6000 },
  );
  await expect(node(page, 'inner')).toHaveCount(0);
  await notice(page).getByRole('button', { name: 'Go to parent' }).click();
  await expect(node(page, 'api')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId('unloadable-files-indicator')).toHaveText("1 file can't be loaded");
  expect(errors).toEqual([]);
});

test('a subsystem whose file is missing at open opens to a notice', async ({ page }) => {
  const errors = await openFiles(page, { [MAIN]: rootWithSub }, 'api');
  await expect(page.getByTestId('unloadable-files-indicator')).toHaveText("1 file can't be loaded");
  await node(page, 'svc').dblclick();
  await expect(notice(page)).toContainText("archcanvas/svc.yaml cannot be loaded:");
  await expect(page.getByTestId('unloadable-files-indicator')).toHaveCount(0);
  expect(errors).toEqual([]);
});
