import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openViewOnlyMemoryProject } from './helpers/memoryProject';
import { waitForViewportToSettle } from './e2e-helpers';
import { screenMatrix } from './helpers/svgScreen';
import { boxOf, centre, node, type Point } from './helpers/zoneProject';

/**
 * A view-only copy on a touch screen (the iPad profile, or Chromium's touch emulation): what a mouse
 * reaches, a finger reaches. A long-press opens the context menu, a double-tap dives or zooms, a
 * tap selects, one finger pans, and the buttons take taps 44px across.
 */

// WebKit can't route requests from a page a service worker controls, which would bypass the
// offline registry fixture.
test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: true, viewport: { width: 834, height: 1194 } });

const MAIN = 'archcanvas/main.yaml';
// Far apart, so the first fit frames them well below the 2x a double-tap can reach.
const FILES = {
  [MAIN]: `apiVersion: v1
project: { name: Touch }
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
  - { id: db, type: data/database, displayName: DB, position: { x: 600, y: 0 } }
  - { id: pay, ref: pay.yaml, position: { x: 0, y: 700 } }
edges:
  - from: { node: api }
    to: { node: db }
`,
  'archcanvas/pay.yaml': `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: gateway, type: compute/service, position: { x: 0, y: 0 } }
  - { id: ledger, ref: ledger.yaml, position: { x: 0, y: 200 } }
`,
  'archcanvas/ledger.yaml': `id: ledger
type: compute/service
displayName: Ledger
nodes:
  - { id: book, type: data/database, position: { x: 0, y: 0 } }
`,
};

async function openCopy(page: Page) {
  await page.goto('/');
  await openViewOnlyMemoryProject(page, FILES);
  await expect(node(page, 'pay')).toBeVisible();
  await waitForViewportToSettle(page);
}

const breadcrumb = (page: Page) => page.getByTestId('breadcrumb');
const menu = (page: Page) => page.getByTestId('context-menu');
const menuItem = (page: Page, name: string | RegExp) => menu(page).getByRole('button', { name, exact: typeof name === 'string' });

/** The viewport as the canvas draws it. */
const viewport = (page: Page) =>
  page.evaluate(() => {
    const m = new DOMMatrix(getComputedStyle(document.querySelector('[data-testid="main-canvas"] .react-flow__viewport')!).transform);
    const pane = document.querySelector('[data-testid="main-canvas"] .react-flow__pane')!.getBoundingClientRect();
    return { x: m.e, y: m.f, zoom: m.a, left: pane.left, top: pane.top };
  });

/**
 * Empty canvas: below API, above Payments. On the left, clear of the details panel that a selection
 * opens over the canvas's right side in portrait.
 */
async function emptySpot(page: Page): Promise<Point> {
  const api = await boxOf(page, 'api');
  const pay = await boxOf(page, 'pay');
  return { x: centre(api).x, y: (api.y + api.height + pay.y) / 2 };
}

/**
 * A finger put down at a point and held: the pointer events a press makes, on what is under it.
 * Playwright's touchscreen can only tap.
 */
const fingerDown = (page: Page, at: Point) =>
  page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__finger = target;
    target.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }),
    );
  }, at);

const fingerUp = (page: Page, at: Point) =>
  page.evaluate(({ x, y }) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const target = (window as any).__finger as Element;
    target.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, pointerId: 41, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y }),
    );
  }, at);

/** Holds a finger at `at` until `shown` is on screen, then lifts it. */
async function longPress(page: Page, at: Point, shown: Locator) {
  await fingerDown(page, at);
  await expect(shown).toBeVisible();
  await fingerUp(page, at);
}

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

/** Selectors of rules in the shipped stylesheets that declare `declaration`. The browser may not keep the declaration itself. */
const rulesDeclaring = (page: Page, declaration: string) =>
  page.evaluate(async (wanted) => {
    const sheets = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
    const texts = await Promise.all(sheets.map((l) => fetch(l.href).then((r) => r.text())));
    const selectors: string[] = [];
    for (const text of texts) {
      for (const [, selector, body] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (body.replace(/\s/g, '').includes(wanted)) selectors.push(selector.trim());
      }
    }
    return selectors;
  }, declaration);

test.describe('touch @view', () => {
  test.beforeEach(async ({ page }) => {
    await openCopy(page);
  });

  test('a long-press on a node opens its menu at the finger, with view items only, and selects nothing; a tap outside closes it', async ({ page }) => {
    const at = centre(await boxOf(page, 'api'));
    const viewProperties = menuItem(page, 'View Properties');
    await longPress(page, at, viewProperties);
    const box = (await menu(page).boundingBox())!;
    expect(box.x).toBeCloseTo(at.x, 0);
    expect(box.y).toBeCloseTo(at.y, 0);
    await expect(menu(page).getByRole('button')).toHaveText(['View Properties']);
    await expect(node(page, 'api')).not.toHaveClass(/\bselected\b/);

    // Still open once the finger is lifted; the next tap anywhere else closes it.
    await expect(viewProperties).toBeVisible();
    const empty = await emptySpot(page);
    await page.touchscreen.tap(empty.x, empty.y);
    await expect(viewProperties).toHaveCount(0);
  });

  test('a long-press on an edge, and on the empty canvas, opens their menus', async ({ page }) => {
    const onEdge = await page
      .locator('[data-testid="main-canvas"] .react-flow__edge path')
      .last()
      .evaluate((path, screenMatrixOf) => {
        const p = path as SVGPathElement;
        const mid = p.getPointAtLength(p.getTotalLength() / 2);
        const m = screenMatrixOf(p);
        return { x: m.a * mid.x + m.c * mid.y + m.e, y: m.b * mid.x + m.d * mid.y + m.f };
      }, await screenMatrix(page));
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.react-flow__edge'), onEdge)).toBe(true);
    await longPress(page, onEdge, menuItem(page, 'View'));
    await expect(menu(page).getByRole('button')).toHaveText(['View']);
    const empty = await emptySpot(page);
    await page.touchscreen.tap(empty.x, empty.y);
    await expect(menu(page)).toHaveCount(0);

    await longPress(page, empty, menuItem(page, 'Fit View'));
    await expect(menu(page).getByRole('button')).toHaveText(['Fit View']);
  });

  test('a long-press near the bottom of the window keeps the menu inside it', async ({ page }) => {
    const pane = (await page.locator('[data-testid="main-canvas"] .react-flow__pane').boundingBox())!;
    const at = { x: pane.x + pane.width / 2, y: pane.y + pane.height - 4 };
    await longPress(page, at, menuItem(page, 'Fit View'));
    const box = (await menu(page).boundingBox())!;
    const room = page.viewportSize()!;
    expect(at.y + box.height).toBeGreaterThan(room.height);
    expect(box.y + box.height).toBeLessThanOrEqual(room.height);
    expect(box.x).toBeCloseTo(at.x, 0);
  });

  test('a double-tap on a node with children dives in, one level', async ({ page }) => {
    const at = centre(await boxOf(page, 'pay'));
    await page.touchscreen.tap(at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
    await expect(node(page, 'gateway')).toBeVisible();
    // Past the navigation's tweens: a second dive, had one run, would have landed by now.
    await page.waitForTimeout(700);
    await expect(breadcrumb(page)).toHaveText(/^Root\s*\/\s*Payments$/);
  });

  for (const motion of ['no-preference', 'reduce'] as const) {
    test(`a double-tap on the empty canvas zooms in 2x around the finger (${motion} motion)`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: motion });
      const at = await emptySpot(page);
      const before = await viewport(page);
      const flowAt = (v: typeof before) => ({ x: (at.x - v.left - v.x) / v.zoom, y: (at.y - v.top - v.y) / v.zoom });
      await page.touchscreen.tap(at.x, at.y);
      await page.touchscreen.tap(at.x, at.y);
      await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(before.zoom * 2, 3);
      await waitForViewportToSettle(page);
      const after = await viewport(page);
      // Exactly 2x: a browser's own dblclick on top of the fallback would make it 4x.
      expect(after.zoom).toBeCloseTo(before.zoom * 2, 3);
      expect(flowAt(after).x).toBeCloseTo(flowAt(before).x, 0);
      expect(flowAt(after).y).toBeCloseTo(flowAt(before).y, 0);
      await expect(breadcrumb(page)).not.toContainText('Payments');
    });
  }

  test('a second double-tap on the empty canvas, once zoomed in, goes back to the fitted view', async ({ page }) => {
    const at = await emptySpot(page);
    const fitted = await viewport(page);
    await page.touchscreen.tap(at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(fitted.zoom * 2, 3);
    await waitForViewportToSettle(page);

    await page.touchscreen.tap(at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(fitted.zoom, 3);
    await waitForViewportToSettle(page);
    const back = await viewport(page);
    expect(back.x).toBeCloseTo(fitted.x, 0);
    expect(back.y).toBeCloseTo(fitted.y, 0);
  });

  test("the long-press menu's View Properties selects the node it was opened on", async ({ page }) => {
    const viewProperties = menuItem(page, 'View Properties');
    await longPress(page, centre(await boxOf(page, 'api')), viewProperties);
    const item = (await viewProperties.boundingBox())!;
    await page.touchscreen.tap(item.x + item.width / 2, item.y + item.height / 2);
    await expect(node(page, 'api')).toHaveClass(/\bselected\b/);
  });

  test('a tap selects a node, and a tap on the empty canvas clears it without zooming', async ({ page }) => {
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    await expect(node(page, 'api')).toHaveClass(/\bselected\b/);
    const before = await viewport(page);
    const empty = await emptySpot(page);
    await page.touchscreen.tap(empty.x, empty.y);
    await expect(node(page, 'api')).not.toHaveClass(/\bselected\b/);
    await page.waitForTimeout(400);
    expect(await viewport(page)).toEqual(before);
  });

  test('one finger dragged on the empty canvas pans it', async ({ page }) => {
    const before = await viewport(page);
    const from = await emptySpot(page);
    await fingerDrag(page, from, { x: from.x - 80, y: from.y - 50 });
    const after = await viewport(page);
    expect(after.x - before.x).toBeCloseTo(-80, 0);
    expect(after.y - before.y).toBeCloseTo(-50, 0);
    expect(after.zoom).toBe(before.zoom);
  });

  test('the canvas turns off the iOS callout and text selection', async ({ page }) => {
    const pane = page.locator('[data-testid="main-canvas"] .react-flow__pane');
    const apiNode = node(page, 'api');
    for (const el of [pane, apiNode]) {
      const userSelect = await el.evaluate((e) => {
        const cs = getComputedStyle(e) as CSSStyleDeclaration & { webkitUserSelect?: string };
        return cs.userSelect || cs.webkitUserSelect;
      });
      expect(userSelect).toBe('none');
    }
    // -webkit-touch-callout exists only in iOS WebKit; elsewhere the browser drops it, so the shipped
    // rule that declares it must apply to the canvas or to an element round it (it is inherited).
    const supported = await page.evaluate(() => CSS.supports('-webkit-touch-callout', 'none'));
    if (supported) {
      for (const el of [pane, apiNode]) {
        expect(await el.evaluate((e) => getComputedStyle(e).getPropertyValue('-webkit-touch-callout'))).toBe('none');
      }
    } else {
      const selectors = await rulesDeclaring(page, '-webkit-touch-callout:none');
      for (const el of [pane, apiNode]) {
        const covered = await el.evaluate(
          (e, list) => list.some((s) => { try { return e.matches(s) || !!e.closest(s); } catch { return false; } }),
          selectors,
        );
        expect(covered, `a rule declaring -webkit-touch-callout: none covers it (${selectors.join(' | ')})`).toBe(true);
      }
    }
  });
});

test.describe('touch targets @view', () => {
  // Wide enough that the left toolbar is open.
  test.use({ viewport: { width: 1366, height: 1024 } });

  test.beforeEach(async ({ page }) => {
    await openCopy(page);
  });

  interface Target { label: string; box: { x: number; y: number; width: number; height: number }; mid: Point }

  /** The buttons `locator` matches, with their boxes. */
  async function targets(locator: Locator): Promise<Target[]> {
    const all: Target[] = [];
    for (const button of await locator.all()) {
      const box = (await button.boundingBox())!;
      const label = (await button.getAttribute('aria-label')) ?? (await button.innerText()).trim();
      all.push({ label, box, mid: centre(box) });
    }
    return all;
  }

  /**
   * Where taps land on the `index`th button `locator` matches, along a line through its middle:
   * walked out from the middle in half pixels until a tap would land on something else.
   */
  const hitSpan = (locator: Locator, index: number, axis: 'x' | 'y') =>
    locator.nth(index).evaluate((b, axis) => {
      const r = b.getBoundingClientRect();
      const mid = axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2;
      const lands = (at: number) => {
        const [x, y] = axis === 'x' ? [at, r.top + r.height / 2] : [r.left + r.width / 2, at];
        return document.elementFromPoint(x, y)?.closest('button') === b;
      };
      let start = mid;
      let end = mid;
      while (start > mid - 60 && lands(start - 0.5)) start -= 0.5;
      while (end < mid + 60 && lands(end + 0.5)) end += 0.5;
      return { start, end, length: end - start };
    }, axis);

  // 44px less the half-pixel steps the span is walked in.
  const FINGER = 43.5;

  test('the toolbar, menubar, panel tabs and zoom buttons take taps 44px across, without changing the layout', async ({ page }) => {
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

    // The left toolbar: 36px buttons 4px apart. Each takes taps 44px wide; up and down, each takes
    // the gap above it, so a tap anywhere in the column lands on a button.
    const select = page.getByRole('button', { name: /^Select/ });
    await expect(select).toBeVisible();
    const tools = select.locator('xpath=../button');
    const toolbar = await targets(tools);
    expect(toolbar.length).toBeGreaterThanOrEqual(5);
    const column: { start: number; end: number; length: number }[] = [];
    for (const [i, t] of toolbar.entries()) {
      expect([t.box.width, t.box.height], t.label).toEqual([36, 36]);
      expect((await hitSpan(tools, i, 'x')).length, `${t.label}, across`).toBeGreaterThanOrEqual(FINGER);
      column.push(await hitSpan(tools, i, 'y'));
    }
    for (const [i, span] of column.entries()) {
      expect(span.start, `${toolbar[i].label} reaches over the gap above it`).toBeLessThanOrEqual(toolbar[i].box.y - 3.5);
      if (column[i + 1]) expect(column[i + 1].start - span.end, `after ${toolbar[i].label}`).toBeLessThanOrEqual(0.5);
    }
    expect(column.at(-1)!.length, `${toolbar.at(-1)!.label}, down`).toBeGreaterThanOrEqual(FINGER);

    // The menubar: File (40px), View and Registry take taps 44px wide, and from the bar's top to its bottom.
    const menuTriggers = page.getByRole('menubar').getByRole('menuitem');
    const menus = await targets(menuTriggers);
    expect(menus.map((m) => m.label)).toEqual(['File', 'View', 'Registry']);
    expect(menus[0].box.width).toBeLessThan(44);
    const bar = (await page.getByRole('menubar').boundingBox())!;
    for (const [i, m] of menus.entries()) {
      expect((await hitSpan(menuTriggers, i, 'x')).length, `${m.label}, across`).toBeGreaterThanOrEqual(FINGER);
      const down = await hitSpan(menuTriggers, i, 'y');
      expect([down.start <= bar.y + 1, down.end >= bar.y + bar.height - 2], `${m.label}, down`).toEqual([true, true]);
    }

    // The zoom buttons, stacked edge to edge: 44px wide, still 26px tall.
    const zoomButtons = page.getByTestId('main-canvas').locator('.react-flow__controls-button');
    const zoom = await targets(zoomButtons);
    expect(zoom.length).toBeGreaterThanOrEqual(3);
    for (const [i, z] of zoom.entries()) {
      expect([z.box.width, z.box.height], z.label).toEqual([26, 26]);
      expect((await hitSpan(zoomButtons, i, 'x')).length, `${z.label}, across`).toBeGreaterThanOrEqual(FINGER);
    }

    // The node panel's tabs, side by side: 44px tall.
    const api = centre(await boxOf(page, 'api'));
    await page.touchscreen.tap(api.x, api.y);
    const tabButtons = page.getByRole('tab');
    await expect(tabButtons).toHaveCount(3);
    const tabs = await targets(tabButtons);
    expect(tabs.map((t) => t.label)).toEqual(['Properties', 'Notes', 'Code']);
    for (const [i, t] of tabs.entries()) {
      expect(t.box.height, t.label).toBeLessThan(44);
      expect((await hitSpan(tabButtons, i, 'y')).length, `${t.label}, down`).toBeGreaterThanOrEqual(FINGER);
    }
  });
});

test.describe('with a mouse @view', () => {
  test.use({ hasTouch: false, isMobile: false });

  test('a held button opens no menu, and a double-click on the empty canvas zooms 2x once', async ({ page }) => {
    await openCopy(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const api = centre(await boxOf(page, 'api'));
    await page.mouse.move(api.x, api.y);
    await page.mouse.down();
    await page.waitForTimeout(800);
    await page.mouse.up();
    await expect(menu(page)).toHaveCount(0);

    const before = await viewport(page);
    const empty = await emptySpot(page);
    await page.mouse.dblclick(empty.x, empty.y);
    await expect.poll(async () => (await viewport(page)).zoom).toBeCloseTo(before.zoom * 2, 3);
    await page.waitForTimeout(400);
    expect((await viewport(page)).zoom).toBeCloseTo(before.zoom * 2, 3);
  });
});
