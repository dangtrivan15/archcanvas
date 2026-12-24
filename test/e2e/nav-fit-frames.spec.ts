import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';
import { diveIntoSubsystem, waitForViewportToSettle } from './e2e-helpers';
import { canvasCommand } from './helpers/canvasCommand';

const ROOT = `apiVersion: v1
project: { name: nested }
nodes:
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 200 } }
`;
// Nested zones: the outer frame reaches well past its member nodes, further than the fit padding.
const PAY = `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: z1, type: zone/network, displayName: ZoneOne, contains: [z2, a] }
  - { id: z2, type: zone/cluster, displayName: ZoneTwo, contains: [z3, b] }
  - { id: z3, type: zone/namespace, displayName: ZoneThree, contains: [c] }
  - { id: a, type: compute/service, position: { x: 0, y: 0 } }
  - { id: b, type: compute/service, position: { x: 600, y: 0 } }
  - { id: c, type: compute/service, position: { x: 1200, y: 400 } }
`;

const boxes = (page: Page) =>
  page.evaluate(() => {
    const cv = document.querySelector('[data-testid="main-canvas"]')!.getBoundingClientRect();
    const r = (id: string) => {
      const b = document.querySelector(`[data-testid="main-canvas"] .react-flow__node[data-id="${id}"]`)!.getBoundingClientRect();
      return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    };
    return { canvas: { left: cv.left, top: cv.top, right: cv.right, bottom: cv.bottom }, z1: r('z1') };
  });

test('entering a subsystem frames its zone frames, as Fit View does', { tag: '@view' }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  await openMemoryProject(page, { 'archcanvas/main.yaml': ROOT, 'archcanvas/pay.yaml': PAY }, 'nested');
  await waitForViewportToSettle(page);
  await diveIntoSubsystem(page, 'Payments');
  await waitForViewportToSettle(page);
  await page.waitForTimeout(1000);

  const entered = await boxes(page);
  expect(entered.z1.left).toBeGreaterThanOrEqual(entered.canvas.left);
  expect(entered.z1.right).toBeLessThanOrEqual(entered.canvas.right);
  expect(entered.z1.top).toBeGreaterThanOrEqual(entered.canvas.top);
  expect(entered.z1.bottom).toBeLessThanOrEqual(entered.canvas.bottom);

  await canvasCommand(page, { type: 'fit-view' });
  await page.waitForTimeout(1000);
  const fitted = await boxes(page);
  for (const k of ['left', 'top', 'right', 'bottom'] as const) {
    expect(Math.abs(entered.z1[k] - fitted.z1[k]), k).toBeLessThan(3);
  }
});
