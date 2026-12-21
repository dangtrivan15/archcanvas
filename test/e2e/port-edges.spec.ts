import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';
import { screenMatrix } from './helpers/svgScreen';

const HTTP = "a#http-out→b#http-in";
const GRPC = "a#grpc-out→b#grpc-in";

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

test.describe('Two edges between the same nodes that differ by port', () => {
  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fileStore = (window as any).__archcanvas_fileStore__;
      const data = fileStore.getState().getCanvas('__root__').data;
      fileStore.getState().updateCanvasData('__root__', {
        ...data,
        nodes: [
          { id: 'a', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'b', type: 'compute/service', position: { x: 500, y: 0 } },
        ],
        edges: [
          { from: { node: 'a', port: 'http-out' }, to: { node: 'b', port: 'http-in' } },
          { from: { node: 'a', port: 'grpc-out' }, to: { node: 'b', port: 'grpc-in' } },
        ],
      });
    });
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  });

  test('are drawn from their own ports, and each one can be clicked and named', async ({ page }) => {
    const paths = await page.locator('.react-flow__edge path.react-flow__edge-path').evaluateAll((els) =>
      els.map((el) => el.getAttribute('d')),
    );
    expect(new Set(paths).size).toBe(2);

    for (const [id, heading] of [
      [HTTP, "a (port 'http-out')→b (port 'http-in')"],
      [GRPC, "a (port 'grpc-out')→b (port 'grpc-in')"],
    ] as const) {
      const { x, y } = await pointOn(page, id);
      await page.mouse.click(x, y);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    }
  });
});
