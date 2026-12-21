import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject, openViewOnlyMemoryProject } from './helpers/memoryProject';
import { waitForViewportToSettle } from './e2e-helpers';
import { selectedBy } from './helpers/selection';
import { boxOf, centre, node, type Point } from './helpers/zoneProject';
import { OVERLAY_SLIDE_EASING, OVERLAY_SLIDE_MS, overlayPassThroughMs } from '../../src-web/lib/overlayTiming';
import { MOVE_TOLERANCE_PX } from '../../src-web/lib/touchGestures';

/**
 * Below 1100px the details panel opens over the canvas's right side on the first tap or click. It
 * slides in at once and lets input through until it settles, so the second half of a double-tap or
 * double-click still reaches the subsystem it covers, and dives into it.
 */

// Two subsystems: pay on the right, under where the panel opens; orders on the left, clear of it.
const FILES = {
  '.archcanvas/main.yaml': `apiVersion: v1
project: { name: Dive }
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 600, y: 0 } }
  - { id: orders, ref: orders.yaml, position: { x: 0, y: 300 } }
`,
  '.archcanvas/pay.yaml': `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: gateway, type: compute/service, position: { x: 0, y: 0 } }
`,
  '.archcanvas/orders.yaml': `id: orders
type: compute/service
displayName: Orders
nodes:
  - { id: queue, type: compute/service, position: { x: 0, y: 0 } }
`,
};

const overlay = (page: Page) => page.getByTestId('details-overlay');
const closeDetails = (page: Page) => overlay(page).getByRole('button', { name: 'Close details' });
const sidePanel = (page: Page) =>
  page.locator('[data-slot="resizable-panel"]').filter({ hasNot: page.getByTestId('main-canvas') });

const rectOf = (l: Locator) =>
  l.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
  });
const inside = (p: Point, r: { left: number; right: number; top: number; bottom: number }) =>
  p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom;

/** Whether a tap at `at` lands inside `l`. */
const landsIn = (l: Locator, at: Point) =>
  l.evaluate((e, { x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && e.contains(hit);
  }, at);

/** The panel at rest: slid in, and taking input. */
async function settled(page: Page) {
  await expect(overlay(page)).toBeVisible();
  await expect(overlay(page)).not.toHaveAttribute('data-settling');
  await overlay(page).evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
}

/** Where the panel lies once it has settled, from a tap or click on `api` (clear of it), and then closed. */
async function settledPanel(page: Page, open: (at: Point) => Promise<void>) {
  await open(centre(await boxOf(page, 'api')));
  await settled(page);
  const rect = await rectOf(overlay(page));
  await closeDetails(page).click();
  await expect(overlay(page)).toHaveCount(0);
  return rect;
}

test.describe('the details panel over the canvas, with a mouse', () => {
  test.skip(({ hasTouch }) => hasTouch, 'The touch block below covers touch screens');
  test.use({ viewport: { width: 1024, height: 768 } });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openMemoryProject(page, FILES);
    await expect(node(page, 'pay')).toBeVisible();
    await waitForViewportToSettle(page);
  });

  test('a double-click dives into a subsystem the panel opening on its first click covers', async ({ page }) => {
    const panel = await settledPanel(page, (at) => page.mouse.click(at.x, at.y));
    const pay = centre(await boxOf(page, 'pay'));
    expect(inside(pay, panel)).toBe(true);

    await page.mouse.move(pay.x, pay.y);
    await page.mouse.down();
    await page.mouse.up();
    // The second click comes once the panel has slid in over pay, and before it takes input.
    const between = await overlay(page).evaluate(async (e, { x, y }) => {
      await Promise.all(e.getAnimations().map((a) => a.finished));
      const r = e.getBoundingClientRect();
      return {
        covers: x > r.left && x < r.right && y > r.top && y < r.bottom,
        settling: e.hasAttribute('data-settling'),
        hit: document.elementFromPoint(x, y)?.closest('.react-flow__node')?.getAttribute('data-id') ?? null,
      };
    }, pay);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });

    await expect(node(page, 'gateway')).toBeVisible();
    // The dive leaves the subsystem's selection, and the panel, behind.
    await expect(overlay(page)).toHaveCount(0);
    expect(between).toEqual({ covers: true, settling: true, hit: 'pay' });
  });

  test('once settled the panel takes clicks, and a click on the node still selected brings it back', async ({ page }) => {
    const api = centre(await boxOf(page, 'api'));
    await page.mouse.click(api.x, api.y);
    await expect(overlay(page)).toHaveAttribute('data-settling');
    await settled(page);
    await closeDetails(page).click();
    await expect(overlay(page)).toHaveCount(0);
    expect((await selectedBy(page)).store).toEqual(['api']);

    await page.mouse.click(api.x, api.y);
    await expect(overlay(page)).toHaveAttribute('data-settling');
    await settled(page);
    await expect(overlay(page).getByRole('heading', { name: 'API', exact: true })).toBeVisible();
  });

  test('at 1280px the details sit beside the canvas, and a double-click dives as before', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForViewportToSettle(page);
    const api = centre(await boxOf(page, 'api'));
    await page.mouse.click(api.x, api.y);
    await expect(sidePanel(page).getByRole('heading', { name: 'API', exact: true })).toBeVisible();
    await expect(overlay(page)).toHaveCount(0);

    const pay = centre(await boxOf(page, 'pay'));
    await page.mouse.dblclick(pay.x, pay.y);
    await expect(node(page, 'gateway')).toBeVisible();
    await expect(overlay(page)).toHaveCount(0);
  });
});

test.describe('the details panel over the canvas, with a finger @view', () => {
  // WebKit can't route requests from a page a service worker controls (see ipad-layout.spec.ts).
  test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: true, viewport: { width: 834, height: 1194 } });

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await openViewOnlyMemoryProject(page, FILES);
    await expect(node(page, 'pay')).toBeVisible();
    await waitForViewportToSettle(page);
  });

  test('a double-tap dives into a subsystem the panel opening on its first tap covers', async ({ page }) => {
    const panel = await settledPanel(page, (at) => page.touchscreen.tap(at.x, at.y));
    const pay = centre(await boxOf(page, 'pay'));
    expect(inside(pay, panel)).toBe(true);

    await page.touchscreen.tap(pay.x, pay.y);
    const settling = await overlay(page).evaluate((e) => e.hasAttribute('data-settling'));
    await page.touchscreen.tap(pay.x, pay.y);

    await expect(node(page, 'gateway')).toBeVisible();
    await expect(overlay(page)).toHaveCount(0);
    expect(settling).toBe(true);
  });

  test("two taps on one subsystem, on its icon and then its name, dive into it", async ({ page }) => {
    const orders = node(page, 'orders');
    const icon = await rectOf(orders.locator('.arch-node-header-icon'));
    const name = await rectOf(orders.locator('.arch-node-header-name'));
    const y = (icon.top + icon.bottom) / 2;
    const first = { x: icon.right - 2, y };
    const second = { x: name.left + 2, y };
    expect(second.x - first.x).toBeLessThanOrEqual(MOVE_TOLERANCE_PX);
    expect(await landsIn(orders.locator('.arch-node-header-icon'), first)).toBe(true);
    expect(await landsIn(orders.locator('.arch-node-header-name'), second)).toBe(true);

    await page.touchscreen.tap(first.x, first.y);
    await page.touchscreen.tap(second.x, second.y);
    await expect(node(page, 'queue')).toBeVisible();
  });

  test('one tap opens the panel; once settled it takes taps, and its close button closes it', async ({ page }) => {
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    await expect(overlay(page)).toHaveAttribute('data-settling');
    expect(await overlay(page).evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');

    await settled(page);
    const close = closeDetails(page);
    const at = centre((await close.boundingBox())!);
    expect(await landsIn(close, at)).toBe(true);
    await page.touchscreen.tap(at.x, at.y);
    await expect(overlay(page)).toHaveCount(0);
    expect((await selectedBy(page)).store).toEqual(['api']);
  });

  test('a tap on the node still selected brings the closed panel back, sliding in and letting taps through', async ({ page }) => {
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    await settled(page);
    await closeDetails(page).tap();
    await expect(overlay(page)).toHaveCount(0);

    await page.touchscreen.tap(api.x, api.y);
    await expect(overlay(page)).toHaveAttribute('data-settling');
    await settled(page);
    await expect(overlay(page).getByRole('heading', { name: 'API', exact: true })).toBeVisible();
  });

  test('with reduced motion the panel appears in place, and still lets taps through at first', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const canvas = await rectOf(page.getByTestId('main-canvas'));
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    const opened = await overlay(page).evaluate((e) => ({
      animations: e.getAnimations().length,
      right: e.getBoundingClientRect().right,
      settling: e.hasAttribute('data-settling'),
    }));
    expect(opened.animations).toBe(0);
    expect(opened.right).toBeCloseTo(canvas.right, 0);
    expect(opened.settling).toBe(true);
    await expect(overlay(page)).not.toHaveAttribute('data-settling', { timeout: overlayPassThroughMs('touch') + 1000 });
  });

  test('the panel slides in over the slide time, on the slide curve', async ({ page }) => {
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    const style = await overlay(page).evaluate((e) => {
      const s = getComputedStyle(e);
      return { name: s.animationName, duration: s.animationDuration, curve: s.animationTimingFunction };
    });
    expect(style).toEqual({ name: 'details-overlay-in', duration: `${OVERLAY_SLIDE_MS / 1000}s`, curve: OVERLAY_SLIDE_EASING });
  });
});
