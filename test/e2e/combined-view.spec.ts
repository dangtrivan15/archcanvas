import { test, expect, type Page } from '@playwright/test';

// The base and the extending project mirror test/fixtures/format-v1/extends/{base,local}.
const BASE = `apiVersion: v1
project:
  name: Base
nodes:
  - id: api
    type: compute/service
    args: { language: TypeScript }
  - id: agent-runtime
    type: compute/worker
    args: { language: Go }
  - id: object-store
    type: data/object-storage
    displayName: Artifact store
    description: Holds build artifacts
    args: { provider: S3, versioning: true }
edges:
  - from: { node: api }
    to: { node: agent-runtime }
    protocol: gRPC
    label: dispatch
  - from: { node: agent-runtime }
    to: { node: object-store }
    protocol: HTTPS
    label: artifacts
`;

const LOCAL = `apiVersion: v1
extends: app
projects: { app: { path: ../base } }
nodes:
  - id: api
    args: { language: Rust }
  - id: cache
    type: compute/service
    add: true
    position: { x: 600, y: 300 }
`;

const baseUntouched = (page: Page) =>
  page.evaluate(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => [...((window as any).__baseFiles__ as Map<string, string>).entries()],
  );

const WATCH_BANNER = 'This file changed on disk, and you have unsaved changes.';

/**
 * Opens LOCAL on an in-memory filesystem. With `withBase`, a second in-memory
 * filesystem (window.__baseFiles__) is injected as the base through the opener
 * override; without it, the real opener runs and cannot reach ../base.
 */
async function open(page: Page, withBase: boolean) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.evaluate(
    async ([local, base, injectBase]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const makeFs = (name: string, files: Map<string, string>) => ({
        getName: () => name,
        getPath: () => null,
        readFile: async (p: string) => {
          if (!files.has(p)) throw new Error('ENOENT ' + p);
          return files.get(p)!;
        },
        readFileBytes: async (p: string) => new TextEncoder().encode(files.get(p) ?? ''),
        writeFile: async (p: string, c: string) => { files.set(p, c); },
        exists: async (p: string) => p === '.archcanvas' || files.has(p),
        mkdir: async () => {},
        listFiles: async () => [...files.keys()],
        listFilesRecursive: async () => [...files.keys()],
        listEntries: async (dir: string) =>
          [...files.keys()]
            .filter((k) => k.startsWith(dir + '/'))
            .map((k) => ({ name: k.slice(dir.length + 1), type: 'file' as const })),
        stat: async (p: string) => ({ type: 'file' as const, size: files.get(p)?.length ?? 0, mtimeMs: 0 }),
        deleteFile: async (p: string) => { files.delete(p); },
        // Makes the real opener treat this as a web project; ../base is outside it.
        getRootHandle: () => ({ name }),
      });
      const files = new Map<string, string>([['.archcanvas/main.yaml', local!]]);
      w.__files__ = files;
      if (injectBase) {
        const baseFiles = new Map<string, string>([['.archcanvas/main.yaml', base!]]);
        w.__baseFiles__ = baseFiles;
        const baseFs = makeFs('base', baseFiles);
        w.__archcanvas_baseStore__.getState().setOpenerOverride(async () => baseFs);
      }
      await w.__archcanvas_fileStore__.getState().openProject(makeFs('local', files));
    },
    [LOCAL, BASE, withBase] as const,
  );
  return errors;
}

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const disk = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__files__.get('.archcanvas/main.yaml') as string);
const save = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__archcanvas_fileStore__.getState().save());
const graph = <T,>(page: Page, fn: string, args: unknown[]) =>
  page.evaluate(
    ([f, a]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const g = (window as any).__archcanvas_graphStore__.getState();
      return g[f as string](...(a as unknown[])) as T;
    },
    [fn, args] as const,
  );

test("the combined canvas shows base nodes with their types and marks this project's changes", async ({ page }) => {
  const errors = await open(page, true);
  for (const id of ['api', 'agent-runtime', 'object-store', 'cache']) await expect(node(page, id)).toBeVisible();

  // Base nodes carry their base types: none is an unknown type.
  await expect(page.locator('.arch-node.unknown-type')).toHaveCount(0);
  await expect(node(page, 'agent-runtime').locator('.arch-node')).not.toHaveClass(/diff-/);
  await expect(node(page, 'api').locator('.arch-node')).toHaveClass(/diff-modified/);
  await expect(node(page, 'cache').locator('.arch-node')).toHaveClass(/diff-added/);
  expect(errors).toEqual([]);
});

test("editing a base node's field writes only that field to the patch entry on save", async ({ page }) => {
  await open(page, true);
  await expect(node(page, 'object-store')).toBeVisible();
  await graph(page, 'updateNode', ['__root__', 'object-store', { args: { provider: 'MinIO', versioning: true } }]);
  await expect(node(page, 'object-store').locator('.arch-node')).toHaveClass(/diff-modified/);
  await save(page);

  const saved = await disk(page);
  const entry = saved.slice(saved.indexOf('id: object-store'));
  const block = entry.split(/\n {2}- id: /)[0];
  expect(block).toContain('provider: MinIO');
  // Nothing from the base leaks into the entry.
  for (const leaked of ['type:', 'position:', 'versioning', 'displayName', 'Artifact store', 'description', 'Holds build artifacts', 'S3']) {
    expect(block).not.toContain(leaked);
  }
  // The rest of the file is untouched.
  expect(saved).toContain('language: Rust');
  expect(saved).not.toContain('agent-runtime');
  expect(await baseUntouched(page)).toEqual([['.archcanvas/main.yaml', BASE]]);
});

test('deleting a base node writes remove: true; undo restores it', async ({ page }) => {
  await open(page, true);
  await expect(node(page, 'agent-runtime')).toBeVisible();
  await graph(page, 'removeNode', ['__root__', 'agent-runtime']);
  // A removed base node stays on the canvas as a ghost.
  await expect(node(page, 'agent-runtime').locator('.arch-node')).toHaveClass(/diff-removed/);
  await save(page);
  const saved = await disk(page);
  expect(saved).toMatch(/id: agent-runtime\n\s+remove: true/);

  await page.keyboard.press('Meta+z');
  await expect(node(page, 'agent-runtime').locator('.arch-node')).not.toHaveClass(/diff-/);
  await save(page);
  expect(await disk(page)).not.toContain('agent-runtime');
  expect(await baseUntouched(page)).toEqual([['.archcanvas/main.yaml', BASE]]);
});

test('a node added in this project can be dragged; a base node cannot', async ({ page }) => {
  await open(page, true);
  await expect(node(page, 'cache')).toBeVisible();
  await expect(node(page, 'object-store')).toBeVisible();
  const transform = (id: string) => node(page, id).evaluate((el) => (el as HTMLElement).style.transform);
  const drag = async (id: string) => {
    // Wait for the viewport to stop moving (fit-to-view animates) before aiming.
    let box = (await node(page, id).boundingBox())!;
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(200);
      const next = (await node(page, id).boundingBox())!;
      const still = next.x === box.x && next.y === box.y && next.width === box.width;
      box = next;
      if (still) break;
    }
    // Off-centre: an edge may run across the middle of the node.
    const x = box.x + box.width - 12;
    const y = box.y + 10;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 40, { steps: 8 });
    await page.mouse.move(x + 80, y + 60, { steps: 8 });
    await page.mouse.up();
  };

  const addedBefore = await transform('cache');
  await drag('cache');
  await expect.poll(() => transform('cache')).not.toBe(addedBefore);

  const baseBefore = await transform('object-store');
  await drag('object-store');
  expect(await transform('object-store')).toBe(baseBefore);
});

test('an agent edit to the base file updates the combined canvas without a conflict', async ({ page }) => {
  await open(page, true);
  await expect(node(page, 'object-store')).toBeVisible();
  // Unsaved edit in this project while the base changes underneath.
  await graph(page, 'updateNode', ['__root__', 'cache', { displayName: 'Hot cache' }]);

  await page.evaluate((base) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((window as any).__baseFiles__ as Map<string, string>).set('.archcanvas/main.yaml', base);
  }, BASE.replace('edges:', '  - id: queue\n    type: compute/worker\nedges:'));

  await expect(node(page, 'queue')).toBeVisible({ timeout: 10000 });
  // No conflict, now or a poll later.
  for (let i = 0; i < 5; i++) {
    await expect(page.getByRole('status').filter({ hasText: WATCH_BANNER })).toHaveCount(0);
    await page.waitForTimeout(500);
  }
  // The unsaved edit survived the recompute.
  expect(
    await page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => (window as any).__archcanvas_fileStore__.getState().getCanvas('__root__').data.nodes.find((n: { id: string }) => n.id === 'cache').displayName,
    ),
  ).toBe('Hot cache');
});

test("with no base folder the banner offers Choose folder and the canvas shows only this project's files", async ({ page }) => {
  await open(page, false);
  const banner = page.getByRole('status').filter({ hasText: 'This project extends' });
  await expect(banner).toContainText('This project extends app at ../base. Choose that folder to see the combined view.');
  await expect(banner.getByRole('button', { name: 'Choose folder' })).toBeVisible();
  await expect(node(page, 'cache')).toBeVisible();
  await expect(node(page, 'agent-runtime')).toHaveCount(0);
  await expect(node(page, 'object-store')).toHaveCount(0);
});
