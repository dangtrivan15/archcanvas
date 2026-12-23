import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openViewOnlyMemoryProject } from './helpers/memoryProject';
import { waitForViewportToSettle } from './e2e-helpers';
import { selectedBy } from './helpers/selection';
import { boxOf, centre, node, type Point } from './helpers/zoneProject';

/**
 * The workbench at iPad sizes, in both orientations: the left toolbar keeps its 48px rail, and
 * below 1100px the details panel opens over the canvas instead of beside it.
 */

// WebKit can't route requests from a page a service worker controls, which would bypass the
// offline registry fixture.
test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: true });

const RAIL = 48;
const PORTRAIT = { width: 834, height: 1194 };
const LANDSCAPE = { width: 1194, height: 834 };

const SIZES = [
  { ...PORTRAIT, overlay: true },
  { ...LANDSCAPE, overlay: false },
  { width: 1024, height: 1366, overlay: true },
  { width: 1366, height: 1024, overlay: false },
];

const MAIN = 'archcanvas/main.yaml';
const FILES = {
  [MAIN]: `apiVersion: v1
project: { name: Tablet }
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
  - { id: db, type: data/database, displayName: DB, position: { x: 400, y: 0 } }
edges:
  - from: { node: api }
    to: { node: db }
`,
};

async function openCopy(page: Page) {
  await page.goto('/');
  await openViewOnlyMemoryProject(page, FILES);
  await expect(node(page, 'api')).toBeVisible();
  await waitForViewportToSettle(page);
}

const toolbar = (page: Page) => page.getByTestId('left-toolbar');
const canvas = (page: Page) => page.getByTestId('main-canvas');
const overlay = (page: Page) => page.getByTestId('details-overlay');
/** The details panel beside the canvas: a panel of its own, showing a node's tabs. */
const sidePanel = (page: Page) =>
  page
    .locator('[data-slot="resizable-panel"]')
    .filter({ hasNot: page.getByTestId('main-canvas') })
    .filter({ has: page.getByRole('tab', { name: 'Properties' }) });
const closeDetails = (page: Page) => overlay(page).getByRole('button', { name: 'Close details' });
const detailsOf = (where: Locator, name: string) => where.getByRole('heading', { name, exact: true });

const widthOf = (l: Locator) => l.evaluate((e) => e.getBoundingClientRect().width);
const rectOf = (l: Locator) =>
  l.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  });

/** The viewport as the canvas draws it. */
const viewport = (page: Page) =>
  page.evaluate(() => {
    const m = new DOMMatrix(getComputedStyle(document.querySelector('[data-testid="main-canvas"] .react-flow__viewport')!).transform);
    return { x: m.e, y: m.f, zoom: m.a };
  });

/** Two frames on: the panel group lays itself out again when the window's size changes. */
const settled = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** The panel over the canvas at rest: slid in, and taking taps. */
async function overlaySettled(page: Page) {
  await expect(overlay(page)).not.toHaveAttribute('data-settling');
  await overlay(page).evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
}

/** Whether a tap at `at` lands inside `l`. */
const landsIn = (l: Locator, at: Point) =>
  l.evaluate((e, { x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return !!hit && e.contains(hit);
  }, at);

/** One finger dragged across the canvas: the touch events WebKit and Chromium make for one. */
const fingerDrag = (page: Page, from: Point, to: Point) =>
  page.evaluate(
    async ({ from, to }) => {
      const target = document.elementFromPoint(from.x, from.y)!;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = document as any;
      const touchAt = (x: number, y: number): Touch => {
        try {
          return new Touch({ identifier: 1, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y });
        } catch {
          // WebKit has no Touch constructor.
          return d.createTouch(window, target, 1, x, y, x, y);
        }
      };
      const list = (...touches: Touch[]) => (typeof d.createTouchList === 'function' ? d.createTouchList(...touches) : touches);
      const send = (type: string, t: Touch, down: boolean) =>
        target.dispatchEvent(
          new TouchEvent(type, { bubbles: true, cancelable: true, touches: down ? list(t) : list(), targetTouches: down ? list(t) : list(), changedTouches: list(t) }),
        );
      let t = touchAt(from.x, from.y);
      send('touchstart', t, true);
      for (let i = 1; i <= 10; i++) {
        t = touchAt(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
        send('touchmove', t, true);
        await new Promise((r) => requestAnimationFrame(r));
      }
      send('touchend', t, false);
    },
    { from, to },
  );

/** The toolbar is at least its rail wide, and every button in it is on screen and inside it. */
async function expectRail(page: Page) {
  expect(await widthOf(toolbar(page))).toBeGreaterThanOrEqual(RAIL);
  const rail = await rectOf(toolbar(page));
  const buttons = toolbar(page).getByRole('button');
  expect(await buttons.count()).toBeGreaterThanOrEqual(5);
  for (const button of await buttons.all()) {
    await expect(button).toBeVisible();
    const b = await rectOf(button);
    expect(b.left).toBeGreaterThanOrEqual(rail.left);
    expect(b.right).toBeLessThanOrEqual(rail.right);
  }
}

test.describe('iPad layout @view', () => {
  for (const size of SIZES) {
    test.describe(`${size.width}×${size.height}`, () => {
      test.use({ viewport: { width: size.width, height: size.height } });

      test.beforeEach(async ({ page }) => {
        await openCopy(page);
      });

      test('the left toolbar keeps its 48px rail and its buttons take taps', async ({ page }) => {
        await expectRail(page);
        const key = toolbar(page).getByRole('button', { name: 'Key', exact: true });
        await key.tap();
        await expect(page.getByTestId('canvas-key')).toBeVisible();
        await key.tap();
        await expect(page.getByTestId('canvas-key')).toHaveCount(0);
      });

      if (size.overlay) {
        test('a tapped node shows its details over the canvas, and the close button hands the canvas back', async ({ page }) => {
          const room = page.viewportSize()!;
          const before = await rectOf(canvas(page));
          // Nothing selected: nothing covers the canvas, which runs to the window's right edge.
          await expect(overlay(page)).toHaveCount(0);
          expect(before.right).toBeCloseTo(room.width, 0);

          const api = centre(await boxOf(page, 'api'));
          await page.touchscreen.tap(api.x, api.y);
          await expect(detailsOf(overlay(page), 'API')).toBeVisible();
          // It slides in and lets taps through first (details-overlay.spec.ts): measured at rest.
          await overlaySettled(page);

          // Over the canvas, not beside it: the canvas keeps its width, and the panel is on top of its right side.
          expect(await rectOf(canvas(page))).toEqual(before);
          const panel = await rectOf(overlay(page));
          expect(panel.right).toBeCloseTo(before.right, 0);
          expect(panel.left).toBeGreaterThan(before.left);
          expect(panel.width).toBeLessThan(before.width);
          const inside = { x: panel.left + panel.width / 2, y: panel.top + panel.height / 2 };
          expect(await landsIn(overlay(page), inside)).toBe(true);

          // A close button a finger can hit, which leaves the node selected.
          const close = closeDetails(page);
          await expect(close).toBeVisible();
          const hit = await rectOf(close);
          expect(hit.width).toBeGreaterThanOrEqual(44);
          expect(hit.height).toBeGreaterThanOrEqual(44);
          await close.tap();
          await expect(overlay(page)).toHaveCount(0);
          expect((await selectedBy(page)).store).toEqual(['api']);

          // Where the panel was, one finger pans the canvas again.
          expect(await landsIn(page.locator('[data-testid="main-canvas"] .react-flow__pane'), inside)).toBe(true);
          const from = await viewport(page);
          await fingerDrag(page, inside, { x: inside.x - 60, y: inside.y + 40 });
          const to = await viewport(page);
          expect(to.x - from.x).toBeCloseTo(-60, 0);
          expect(to.y - from.y).toBeCloseTo(40, 0);

          // Another tap on a node opens it again; a tap on the empty canvas puts it away.
          const db = centre(await boxOf(page, 'db'));
          await page.touchscreen.tap(db.x, db.y);
          await expect(detailsOf(overlay(page), 'DB')).toBeVisible();
          const empty = { x: before.left + 120, y: before.bottom - 120 };
          expect(await landsIn(page.locator('[data-testid="main-canvas"] .react-flow__pane'), empty)).toBe(true);
          await page.touchscreen.tap(empty.x, empty.y);
          await expect(overlay(page)).toHaveCount(0);
        });
      } else {
        test('a tapped node shows its details beside the canvas', async ({ page }) => {
          const api = centre(await boxOf(page, 'api'));
          await page.touchscreen.tap(api.x, api.y);
          await expect(detailsOf(sidePanel(page), 'API')).toBeVisible();
          await expect(overlay(page)).toHaveCount(0);
          const c = await rectOf(canvas(page));
          const panel = await rectOf(sidePanel(page));
          expect(panel.left).toBeGreaterThanOrEqual(c.right);
          expect(panel.right).toBeCloseTo(page.viewportSize()!.width, 0);
        });
      }
    });
  }

  test('turning from landscape to portrait and back keeps the selection and the viewport', async ({ page }) => {
    await page.setViewportSize(LANDSCAPE);
    await openCopy(page);
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    await expect(detailsOf(sidePanel(page), 'API')).toBeVisible();
    const seen = await viewport(page);

    await page.setViewportSize(PORTRAIT);
    await settled(page);
    await expect(detailsOf(overlay(page), 'API')).toBeVisible();
    await expect(sidePanel(page)).toHaveCount(0);
    expect(await selectedBy(page)).toEqual({ reactFlow: ['api'], store: ['api'] });
    expect(await viewport(page)).toEqual(seen);
    await expectRail(page);

    await page.setViewportSize(LANDSCAPE);
    await settled(page);
    await expect(detailsOf(sidePanel(page), 'API')).toBeVisible();
    await expect(overlay(page)).toHaveCount(0);
    expect(await selectedBy(page)).toEqual({ reactFlow: ['api'], store: ['api'] });
    expect(await viewport(page)).toEqual(seen);
    await expectRail(page);
  });

  test('in an iPad window, the top bar starts after the system window controls', async ({ page }) => {
    // The page can't be put in a Home Screen window here, so the mark the watcher sets is set directly.
    await page.setViewportSize(PORTRAIT);
    await openCopy(page);
    const logo = page.getByRole('img', { name: 'ArchCanvas' }).first();
    const menus = ['File', 'View'].map((name) => page.getByRole('menuitem', { name, exact: true }));
    const leftOf = async (l: Locator) => (await rectOf(l)).left;
    expect(await leftOf(logo)).toBeLessThan(24);

    await page.evaluate(() => document.documentElement.toggleAttribute('data-window-controls', true));
    expect(await leftOf(logo)).toBeGreaterThanOrEqual(68);
    for (const menu of menus) expect((await rectOf(menu)).right).toBeLessThanOrEqual(PORTRAIT.width);
    await menus[0].tap();
    await expect(page.getByRole('menuitem', { name: /open…/i })).toBeVisible();

    await page.keyboard.press('Escape');
    await page.evaluate(() => document.documentElement.toggleAttribute('data-window-controls', false));
    expect(await leftOf(logo)).toBeLessThan(24);
  });

  test('a fixed band at the top of the first HTML frame turns off the iPadOS edge blur', async ({ page, request }) => {
    // WebKit hit-tests 4px below the top centre of an installed web app and drops its blur only when
    // the first fixed box there is >= 90% of the viewport wide, > 10px tall and opaque, with no backdrop-filter.
    const html = await (await request.get('/')).text();
    expect(html).toContain('id="ios-edge-band"');

    await page.setViewportSize(PORTRAIT);
    await openCopy(page);
    const band = page.locator('#ios-edge-band');
    const look = () =>
      band.evaluate((e) => {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        const alpha = Number(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/.exec(s.backgroundColor)?.[1] ?? 1);
        return { position: s.position, top: r.top, width: r.width, height: r.height, color: s.backgroundColor, alpha, backdrop: s.backdropFilter };
      });
    const menubarColor = () => page.locator('[data-slot="menubar"]').evaluate((e) => getComputedStyle(e).backgroundColor);

    const seen = await look();
    expect(seen.position).toBe('fixed');
    expect(seen.top).toBe(0);
    expect(seen.width).toBeGreaterThanOrEqual(PORTRAIT.width * 0.9);
    expect(seen.height).toBeGreaterThan(10);
    expect(seen.alpha).toBeGreaterThanOrEqual(0.75);
    expect(seen.backdrop).toBe('none');
    expect(seen.color).toBe(await menubarColor());

    // Invisible to the page: taps in the strip reach the top bar, and the page gains no scroll.
    const hit = await page.evaluate(() => document.elementFromPoint(innerWidth / 2, 4)?.closest('[data-slot="menubar"]') !== null);
    expect(hit).toBe(true);
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight <= document.scrollingElement!.clientHeight)).toBe(true);

    // It follows the theme, as the top bar does.
    await page.getByRole('menuitem', { name: 'View', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'Appearance' }).tap();
    await page.locator('[data-palette="archcanvas"]').tap();
    await expect.poll(async () => (await look()).color).not.toBe(seen.color);
    expect((await look()).color).toBe(await menubarColor());
  });

  test('what the user folded stays folded through a turn', async ({ page }) => {
    // The details panel folded in an earlier session, and the copy opened in portrait.
    await page.goto('/');
    await page.evaluate(() =>
      localStorage.setItem('archcanvas:panel-layout', JSON.stringify({ leftCollapsed: false, rightCollapsed: true, showStatusBar: true })),
    );
    await page.setViewportSize(PORTRAIT);
    await openCopy(page);
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    await expect(detailsOf(overlay(page), 'API')).toBeVisible();

    // The toolbar folded away from the View menu.
    await page.getByRole('menuitem', { name: 'View' }).tap();
    await page.getByRole('menuitem', { name: 'Toggle Left Panel' }).tap();
    await expect.poll(() => widthOf(toolbar(page))).toBe(0);

    // Turned to landscape: both stay folded, and the choices stay stored.
    await page.setViewportSize(LANDSCAPE);
    await settled(page);
    expect(await widthOf(toolbar(page))).toBe(0);
    const details = page.locator('[data-slot="resizable-panel"]').last();
    await expect(details.getByRole('button', { name: 'Expand right panel' })).toBeVisible();
    expect(await widthOf(details)).toBeLessThanOrEqual(28);
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('archcanvas:panel-layout')!));
    expect(await stored()).toMatchObject({ leftCollapsed: true, rightCollapsed: true });

    // And back.
    await page.setViewportSize(PORTRAIT);
    await settled(page);
    expect(await widthOf(toolbar(page))).toBe(0);
    await page.getByRole('menuitem', { name: 'View' }).tap();
    await page.getByRole('menuitem', { name: 'Toggle Left Panel' }).tap();
    await settled(page);
    await expectRail(page);
    expect(await stored()).toMatchObject({ leftCollapsed: false, rightCollapsed: true });
  });

  test.describe('after a 1920px window', () => {
    // A desktop browser, where the details panel is dragged with a mouse.
    test.use({ hasTouch: false, isMobile: false, viewport: { width: 1920, height: 1080 } });

    test('a panel layout left by a wide window never squeezes the toolbar', async ({ page }) => {
      await openCopy(page);
      // The details panel dragged as narrow as it goes without folding away.
      const handle = page.locator('[data-slot="resizable-handle"]').last();
      const grip = centre((await handle.boundingBox())!);
      await page.mouse.move(grip.x, grip.y);
      await page.mouse.down();
      await page.mouse.move(1920 - 235, grip.y, { steps: 10 });
      await page.mouse.up();
      const right = await widthOf(page.locator('[data-slot="resizable-panel"]').last());
      expect(right).toBeGreaterThanOrEqual(220);
      expect(right).toBeLessThan(260);

      // The window narrowed step by step, through the iPad widths.
      for (const width of [1366, 1194, 1024, 834]) {
        await page.setViewportSize({ width, height: 1024 });
        await settled(page);
        expect(await widthOf(toolbar(page)), `${width}px`).toBeGreaterThanOrEqual(RAIL);
      }

      // What the session left stored, read by the next one.
      for (const size of [PORTRAIT, { width: 1366, height: 1024 }]) {
        await page.setViewportSize(size);
        await openCopy(page);
        await expectRail(page);
      }
    });
  });
});
