import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';
import { diveIntoSubsystem, waitForViewportToSettle } from './e2e-helpers';

const ROOT = `apiVersion: v1
project: { name: nested }
nodes:
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
const PAY = `id: pay
type: compute/service
displayName: Payments
nodes: []
`;

const transform = (page: Page) =>
  page.evaluate(() => {
    const t = document.querySelector<HTMLElement>('[data-testid="main-canvas"] .react-flow__viewport')!.style.transform;
    const m = t.match(/translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\((-?[\d.]+)\)/)!;
    return { x: parseFloat(m[1]), y: parseFloat(m[2]), zoom: parseFloat(m[3]) };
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
