import { test, expect, type Page } from '@playwright/test';
import { waitForViewportToSettle } from './e2e-helpers';
import { openMemoryProject } from './helpers/memoryProject';

// The flowing dash on async edges repaints every frame, so it is held still while the
// canvas is busy or the edge is out of view, and it never runs on edges with no traffic.

const node = (id: string, x: number, y: number) =>
  `  - id: ${id}\n    type: compute/service\n    displayName: Service ${id}\n    position: { x: ${x}, y: ${y} }`;
const kafka = (from: string, to: string) => `  - from: { node: ${from} }\n    to: { node: ${to} }\n    protocol: Kafka`;
const project = (nodes: string[], edges: string[]) =>
  `apiVersion: v1\nproject:\n  name: Dash\nnodes:\n${nodes.join('\n')}\nedges:\n${edges.join('\n')}\n`;

const THREE_IN_A_ROW = project(
  [node('n0', 0, 0), node('n1', 260, 0), node('n2', 520, 0)],
  [kafka('n0', 'n1'), kafka('n1', 'n2')],
);

async function open(page: Page, main: string, edgeCount: number) {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { '.archcanvas/main.yaml': main }, 'dash');
  await expect(page.locator('.edge-async')).toHaveCount(edgeCount);
  await waitForViewportToSettle(page);
}

// null while ReactFlow briefly unmounts the edge (it re-measures a node after a drag).
const playState = (page: Page, edgeId: string) =>
  page.evaluate((id) => {
    const path = document.getElementById(id);
    return path ? getComputedStyle(path).animationPlayState : null;
  }, edgeId);

const canvas = (page: Page) => page.getByTestId('main-canvas');

test.describe('Async edge dash', () => {
  test('pauses while the viewport moves and runs again once it stops', async ({ page }) => {
    await open(page, THREE_IN_A_ROW, 2);
    const edge = 'n0→n1';
    expect(await playState(page, edge)).toBe('running');

    const pane = (await page.locator('[data-testid="main-canvas"] .react-flow__pane').boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height - 40);
    // One wheel event pans the canvas (panOnScroll).
    await page.mouse.wheel(0, 120);
    expect(await playState(page, edge)).toBe('paused');

    await page.waitForTimeout(600);
    expect(await playState(page, edge)).toBe('running');
    await expect(canvas(page)).not.toHaveAttribute('data-viewport-moving');
  });

  test('pauses while a node is dragged and runs again on release', async ({ page }) => {
    await open(page, THREE_IN_A_ROW, 2);
    const edge = 'n1→n2';
    const box = (await page.locator('.react-flow__node[data-id="n1"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 50, box.y + box.height / 2, { steps: 5 });
    expect(await playState(page, edge)).toBe('paused');

    await page.mouse.up();
    await expect.poll(() => playState(page, edge)).toBe('running');
    await expect(canvas(page)).not.toHaveAttribute('data-nodes-dragging');
  });

  test('is static on inherited, diff-removed and callback edges', async ({ page }) => {
    // EdgeRenderer.css is global once the canvas has mounted.
    await open(page, THREE_IN_A_ROW, 2);
    const names = await page.evaluate(() => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const classes = {
        inherited: 'react-flow__edge-path edge-async edge-inherited',
        removed: 'react-flow__edge-path edge-async edge-diff-removed',
        callback: 'react-flow__edge-path edge-async edge-callback',
        control: 'react-flow__edge-path edge-async',
      };
      const paths = Object.entries(classes).map(([key, cls]) => {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('class', cls);
        path.setAttribute('d', 'M0 0 L100 0');
        svg.appendChild(path);
        return [key, path] as const;
      });
      document.body.appendChild(svg);
      const result = Object.fromEntries(paths.map(([key, path]) => [key, getComputedStyle(path).animationName]));
      svg.remove();
      return result;
    });
    expect(names).toEqual({ inherited: 'none', removed: 'none', callback: 'none', control: 'dash-flow' });
  });

  test('pauses an edge that is outside the canvas', async ({ page }) => {
    // One edge by a corner, one far away from it.
    const main = project(
      [node('a', 0, 0), node('b', 260, 0), node('c', 900, 500), node('d', 1160, 500)],
      [kafka('a', 'b'), kafka('c', 'd')],
    );
    await open(page, main, 2);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('archcanvas:fit-view')));
    await waitForViewportToSettle(page);

    // Zoom in to 2x around node a (Ctrl+wheel is a pinch zoom).
    const a = (await page.locator('.react-flow__node[data-id="a"]').boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    const scale = () =>
      page.evaluate(() => {
        const t = (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform;
        return Number(/scale\(([^)]+)\)/.exec(t)?.[1]);
      });
    await page.keyboard.down('Control');
    for (let i = 0; i < 20 && (await scale()) < 2; i++) await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    expect(await scale()).toBeGreaterThanOrEqual(2);
    await waitForViewportToSettle(page);

    const far = page.locator('[id="c→d"]');
    await expect(far).toHaveAttribute('data-offscreen');
    expect(await playState(page, 'c→d')).toBe('paused');

    const near = page.locator('[id="a→b"]');
    await expect(near).not.toHaveAttribute('data-offscreen');
    expect(await playState(page, 'a→b')).toBe('running');
  });
});
