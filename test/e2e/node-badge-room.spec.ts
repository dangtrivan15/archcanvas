import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';
import { legacyShapeFiles } from './helpers/legacyShapes';
import { openMemoryProject } from './helpers/memoryProject';

/**
 * A node's corner icons sit over the top right of its header, shown as one "…" at rest. The header
 * leaves room for the "…" only on a node that has icons (the diamond, which centres its title, for
 * every icon); a node without icons is as wide as ever. Boxes are compared, as a screenshot would
 * pass with a title running under the "…".
 */

const NO_NODES = `apiVersion: v1
project:
  name: badge-room
entities:
  - name: Outline
`;

const LONG_NAME = 'Order events dead-letter queue (retries)';

const SHAPES = [
  { shape: 'rectangle', type: 'compute/service' },
  { shape: 'cylinder', type: 'data/database' },
  { shape: 'pipe', type: 'messaging/message-queue' },
  { shape: 'stadium', type: 'network/api-gateway' },
  { shape: 'container', type: 'compute/container' },
  { shape: 'diamond', type: 'legacy/diamond' },
];

const WITH_BADGES = {
  notes: [{ author: 'ops', content: 'Partitioned by customer id.' }],
  codeRefs: ['src/orders/queue.ts'],
};

async function addNode(page: Page, id: string, type: string, extra: Record<string, unknown>) {
  await page.evaluate(
    ({ id, type, extra, name }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_graphStore__.getState().addNode('__root__', {
        id,
        type,
        displayName: name,
        position: { x: 200, y: 200 },
        ...extra,
      });
    },
    { id, type, extra, name: LONG_NAME },
  );
  await page.waitForTimeout(300);
}

async function removeNode(page: Page, id: string) {
  await page.evaluate((id) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__archcanvas_graphStore__.getState().removeNode('__root__', id);
  }, id);
  await expect(page.locator('.react-flow__node')).toHaveCount(0);
}

const measure = (page: Page, shape: string) =>
  page.locator(`.react-flow__node .node-shape-${shape}`).evaluate((el: HTMLElement) => {
    const name = el.querySelector('.arch-node-header-name')!.getBoundingClientRect();
    // At rest the corner shows only the "…".
    const badges = el.querySelector('.arch-node-badge-more')?.getBoundingClientRect();
    return {
      width: el.getBoundingClientRect().width,
      nameRight: name.right,
      nameWidth: name.width,
      badgesLeft: badges ? badges.left : null,
      badgesRight: badges ? badges.right : null,
      nameFull: el.querySelector('.arch-node-header-name')!.scrollWidth,
    };
  });

test.describe('Node headers leave room for badges only when there are badges', { tag: '@view' }, () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await openMemoryProject(page, { ...legacyShapeFiles('legacy', ['diamond']), '.archcanvas/main.yaml': NO_NODES }, 'badge-room');
  });

  for (const { shape, type } of SHAPES) {
    test(`${shape}: a long name stays clear of two badges, and a node without badges keeps its width`, async ({ page }) => {
      await addNode(page, 'plain', type, {});
      await expect(page.locator(`.react-flow__node .node-shape-${shape}`)).toBeVisible();
      const plain = await measure(page, shape);
      expect(plain.badgesLeft).toBeNull();
      await removeNode(page, 'plain');

      await addNode(page, 'badged', type, WITH_BADGES);
      await expect(page.locator(`.react-flow__node .node-shape-${shape} .arch-node-badge`)).toHaveCount(2);
      const badged = await measure(page, shape);

      // The name is shown whole, and ends before the "…" begins.
      expect(badged.nameWidth).toBeGreaterThanOrEqual(badged.nameFull - 1);
      expect(badged.nameRight).toBeLessThanOrEqual(badged.badgesLeft!);
      // The room costs width, only on the node that has badges.
      expect(badged.width).toBeGreaterThan(plain.width);
    });
  }

  test('diamond: the title stays centred when there are badges', async ({ page }) => {
    await addNode(page, 'badged', 'legacy/diamond', WITH_BADGES);
    const { nodeMid, nameMid } = await page.locator('.react-flow__node .node-shape-diamond').evaluate((el: HTMLElement) => {
      const n = el.getBoundingClientRect();
      const t = el.querySelector('.arch-node-header-name')!.getBoundingClientRect();
      return { nodeMid: n.left + n.width / 2, nameMid: t.left + t.width / 2 };
    });
    // The icon shares the header, so the name sits a half icon-and-gap left of centre; room is symmetric.
    expect(Math.abs(nameMid - nodeMid)).toBeLessThan(14);
  });

  test('a node without badges has no padding added to its header', async ({ page }) => {
    await addNode(page, 'plain', 'compute/service', {});
    const padding = await page
      .locator('.react-flow__node .arch-node-header')
      .evaluate((el) => getComputedStyle(el).paddingRight);
    expect(padding).toBe('0px');
  });
});
