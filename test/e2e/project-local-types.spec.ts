import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject, memoryFiles } from './helpers/memoryProject';

/**
 * A project's own NodeDefs (`.archcanvas/nodedefs/`) load after the project opens, and again
 * whenever the NodeDef watcher sees one change. Nodes of those types are drawn with them
 * either way, from a single open.
 */

const TYPE_FILE = '.archcanvas/nodedefs/local-queue.yaml';

const queueType = (shape: string, displayName: string) => `kind: NodeDef
apiVersion: v1
metadata:
  name: queue
  namespace: local
  version: 1.0.0
  displayName: ${displayName}
  description: This project's own queue type.
  icon: MessageSquare
  shape: ${shape}
spec: {}
`;

const MAIN = `apiVersion: v1
project:
  name: local-types
nodes:
  - id: q
    type: local/queue
    displayName: Orders
    position: { x: 0, y: 0 }
`;

const canvas = (page: Page) => page.getByTestId('main-canvas');
const node = (page: Page) => canvas(page).locator('.react-flow__node[data-id="q"] .arch-node');

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { [TYPE_FILE]: queueType('pipe', 'Queue'), '.archcanvas/main.yaml': MAIN }, 'local-types');
});

test("a node of the project's own type is drawn with it on the first open", { tag: '@view' }, async ({ page }) => {
  await expect(node(page)).toHaveClass(/\bnode-shape-pipe\b/);
  await expect(node(page)).not.toHaveClass(/\bunknown-type\b/);
  await expect(canvas(page).getByText('Unknown type')).toHaveCount(0);
});

test("editing the type's file redraws its nodes and the open detail panel", async ({ page }) => {
  await expect(node(page)).toHaveClass(/\bnode-shape-pipe\b/);
  await node(page).click();
  const panelTypeName = page.getByText('Queue', { exact: true });
  await expect(panelTypeName).toBeVisible();

  await page.evaluate(([path, content]) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((window as any).__files__ as Map<string, string>).set(path, content);
  }, [TYPE_FILE, queueType('cylinder', 'Stream')] as const);
  expect((await memoryFiles(page))[TYPE_FILE]).toContain('shape: cylinder');

  // The watcher polls every 3 s and debounces 0.5 s.
  await expect(node(page)).toHaveClass(/\bnode-shape-cylinder\b/, { timeout: 10_000 });
  await expect(node(page)).toHaveClass(/\bselected\b/);
  await expect(page.getByText('Stream', { exact: true })).toBeVisible();
  await expect(panelTypeName).toHaveCount(0);
});
