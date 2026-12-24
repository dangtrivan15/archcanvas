import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { waitForViewportToSettle } from './e2e-helpers';
import { openMemoryProject } from './helpers/memoryProject';
import { screenMatrix } from './helpers/svgScreen';
import { fingersDown, fingersMove, fingersUp } from './helpers/touch';
import { canvasCommand } from './helpers/canvasCommand';

// The dash on an async edge flows only on the edge being looked at (hovered or selected): a
// flowing dash repaints every frame, and one on screen costs as much as many. Even then it is
// held still while the canvas is busy or the edge is out of view, never runs on edges with no
// traffic, and never runs under reduced motion.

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
  await openMemoryProject(page, { 'archcanvas/main.yaml': main }, 'dash');
  await expect(page.locator('.edge-async')).toHaveCount(edgeCount);
  await waitForViewportToSettle(page);
}

// null while ReactFlow briefly unmounts the edge (it re-measures a node after a drag).
const dash = (page: Page, edgeId: string) =>
  page.evaluate((id) => {
    const path = document.getElementById(id);
    if (!path) return null;
    const style = getComputedStyle(path);
    return { name: style.animationName, state: style.animationPlayState };
  }, edgeId);
const FLOWING = { name: 'dash-flow', state: 'running' };
const STILL = { name: 'none', state: 'running' };
const PAUSED = { name: 'dash-flow', state: 'paused' };

/** A point a third of the way along the edge's drawn path, in page coordinates. */
async function pointOn(page: Page, edgeId: string): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([id, screenMatrixOf]) => {
      const group = [...document.querySelectorAll('.react-flow__edge')].find((g) => g.getAttribute('data-id') === id);
      const path = group?.querySelector('path.edge-interaction-zone') as SVGPathElement | null;
      if (!path) throw new Error(`no edge ${id}`);
      const p = path.getPointAtLength(path.getTotalLength() / 3);
      const m = screenMatrixOf(path);
      return { x: p.x * m.a + p.y * m.c + m.e, y: p.x * m.b + p.y * m.d + m.f };
    },
    [edgeId, await screenMatrix(page)] as const,
  );
}

/** An empty spot on the pane, below the row of nodes. */
async function emptyPane(page: Page): Promise<{ x: number; y: number }> {
  const pane = (await page.locator('[data-testid="main-canvas"] .react-flow__pane').boundingBox())!;
  return { x: pane.x + pane.width / 2, y: pane.y + pane.height - 40 };
}

const canvas = (page: Page) => page.getByTestId('main-canvas');

async function select(page: Page, edgeId: string) {
  const { x, y } = await pointOn(page, edgeId);
  await page.mouse.click(x, y);
  const away = await emptyPane(page);
  await page.mouse.move(away.x, away.y);
  await expect(page.locator(`[id="${edgeId}"]`)).toHaveClass(/edge-selected/);
  // The detail panel opens and the canvas refits; the dash is held still until that settles.
  await waitForViewportToSettle(page);
  await expect(canvas(page)).not.toHaveAttribute('data-viewport-moving');
}

test.describe('Async edge dash', { tag: '@view' }, () => {
  test('is still at rest and flows only on the edge that is hovered or selected', async ({ page }) => {
    await open(page, THREE_IN_A_ROW, 2);
    expect(await dash(page, 'n0→n1')).toEqual(STILL);
    expect(await dash(page, 'n1→n2')).toEqual(STILL);

    // Near the line (inside its wider hover zone), then across the drawn dash itself:
    // the edge stays hovered the whole way.
    const on = await pointOn(page, 'n0→n1');
    await page.mouse.move(on.x, on.y - 8);
    await expect.poll(() => dash(page, 'n0→n1')).toEqual(FLOWING);
    expect(await dash(page, 'n1→n2')).toEqual(STILL);
    for (const dy of [-4, 0, 4, 0]) {
      await page.mouse.move(on.x, on.y + dy);
      expect(await dash(page, 'n0→n1')).toEqual(FLOWING);
    }

    const away = await emptyPane(page);
    await page.mouse.move(away.x, away.y);
    await expect.poll(() => dash(page, 'n0→n1')).toEqual(STILL);

    await select(page, 'n1→n2');
    expect(await dash(page, 'n1→n2')).toEqual(FLOWING);
    expect(await dash(page, 'n0→n1')).toEqual(STILL);

    // A click on the empty pane clears the selection.
    await page.mouse.click(away.x, away.y);
    await expect.poll(() => dash(page, 'n1→n2')).toEqual(STILL);
  });

  test('pauses while the viewport moves and runs again once it stops', async ({ page, hasTouch }) => {
    await open(page, THREE_IN_A_ROW, 2);
    const edge = 'n0→n1';
    await select(page, edge);
    expect(await dash(page, edge)).toEqual(FLOWING);

    if (hasTouch) {
      // A finger dragged across the empty canvas pans it; it is still on the screen here.
      const from = await emptyPane(page);
      await fingersDown(page, [from]);
      await fingersMove(page, [{ x: from.x - 60, y: from.y - 40 }]);
      expect(await dash(page, edge)).toEqual(PAUSED);
      await fingersUp(page);
    } else {
      // One wheel event pans the canvas (panOnScroll).
      await page.mouse.wheel(0, 120);
      expect(await dash(page, edge)).toEqual(PAUSED);
    }

    await page.waitForTimeout(600);
    expect(await dash(page, edge)).toEqual(FLOWING);
    await expect(canvas(page)).not.toHaveAttribute('data-viewport-moving');
  });

  test('pauses while a node is dragged and runs again on release', async ({ page }) => {
    await open(page, THREE_IN_A_ROW, 2);
    const edge = 'n1→n2';
    await select(page, edge);
    const box = (await page.locator('.react-flow__node[data-id="n0"]').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 50, box.y + box.height / 2, { steps: 5 });
    expect((await dash(page, edge))?.state).toBe('paused');

    await page.mouse.up();
    await expect.poll(async () => (await dash(page, edge))?.state).toBe('running');
    await expect(canvas(page)).not.toHaveAttribute('data-nodes-dragging');
  });

  test('never flows on inherited, diff-removed or callback edges, or under reduced motion', async ({ page }) => {
    // EdgeRenderer.css is global once the canvas has mounted.
    await open(page, THREE_IN_A_ROW, 2);
    const names = () =>
      page.evaluate(() => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const base = 'react-flow__edge-path edge-async';
        const classes = {
          inherited: `${base} edge-selected edge-inherited`,
          removed: `${base} edge-selected edge-diff-removed`,
          callback: `${base} edge-selected edge-callback`,
          hoveredCallback: `${base} edge-hovered edge-callback`,
          rest: base,
          hovered: `${base} edge-hovered`,
          selected: `${base} edge-selected`,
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

    expect(await names()).toEqual({
      inherited: 'none', removed: 'none', callback: 'none', hoveredCallback: 'none',
      rest: 'none', hovered: 'dash-flow', selected: 'dash-flow',
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await names()).toEqual({
      inherited: 'none', removed: 'none', callback: 'none', hoveredCallback: 'none',
      rest: 'none', hovered: 'none', selected: 'none',
    });
  });

  test('pauses a selected edge once it is outside the canvas', async ({ page, hasTouch }) => {
    // One edge by a corner, one far away from it.
    const main = project(
      [node('a', 0, 0), node('b', 260, 0), node('c', 900, 500), node('d', 1160, 500)],
      [kafka('a', 'b'), kafka('c', 'd')],
    );
    await open(page, main, 2);
    const fit = async () => {
      await canvasCommand(page, { type: 'fit-view' });
      await waitForViewportToSettle(page);
    };
    await fit();
    await select(page, 'c→d');
    // The detail panel narrowed the canvas; fit again so both edges are in view.
    await fit();
    await expect.poll(() => dash(page, 'c→d')).toEqual(FLOWING);

    // Zoom in to 2x around node a: a pinch, with two fingers or as Ctrl+wheel (a trackpad's pinch).
    const a = (await page.locator('.react-flow__node[data-id="a"]').boundingBox())!;
    const scale = () =>
      page.evaluate(() => {
        const t = (document.querySelector('.react-flow__viewport') as HTMLElement).style.transform;
        return Number(/scale\(([^)]+)\)/.exec(t)?.[1]);
      });
    if (hasTouch) {
      // On the empty canvas just below a: a finger on the node would drag it.
      const at = { x: a.x + a.width / 2, y: a.y + a.height + 30 };
      await fingersDown(page, [{ x: at.x - 20, y: at.y }, { x: at.x + 20, y: at.y }]);
      await fingersMove(page, [{ x: at.x - 120, y: at.y }, { x: at.x + 120, y: at.y }]);
      await fingersUp(page);
    } else {
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await page.keyboard.down('Control');
      for (let i = 0; i < 20 && (await scale()) < 2; i++) await page.mouse.wheel(0, -100);
      await page.keyboard.up('Control');
    }
    expect(await scale()).toBeGreaterThanOrEqual(2);
    await waitForViewportToSettle(page);

    const far = page.locator('[id="c→d"]');
    await expect(far).toHaveClass(/edge-selected/);
    await expect(far).toHaveAttribute('data-offscreen');
    expect(await dash(page, 'c→d')).toEqual(PAUSED);

    await expect(page.locator('[id="a→b"]')).not.toHaveAttribute('data-offscreen');
  });
});
