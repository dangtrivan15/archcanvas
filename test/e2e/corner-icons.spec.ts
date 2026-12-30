import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp, waitForViewportToSettle } from './e2e-helpers';
import { openMemoryProject } from './helpers/memoryProject';
import { legacyShapeFiles } from './helpers/legacyShapes';
import { drag } from './helpers/zoneProject';
import { NEEDS_APPLE_WEBKIT, webkitOffMac } from './helpers/folderPick';

/**
 * A node with notes, code references or nodes inside shows one "…" in its corner at rest. Pointed
 * at, selected, or reached with the keyboard, it shows the icons in its place, and a click on an
 * icon opens what it stands for: the Notes tab, the Code tab, or the subsystem.
 */

const LONG_NAME = 'Order events dead-letter replayer';

const ROOT = `apiVersion: v1
project: { name: icons }
nodes:
  - id: dlq
    type: compute/service
    displayName: ${LONG_NAME}
    position: { x: 0, y: 0 }
    notes:
      - { author: ops, content: Run by hand after an outage. }
    codeRefs: [services/orders/src/replay.ts]
  - id: db
    type: data/database
    displayName: Orders DB
    position: { x: 0, y: 200 }
    notes:
      - { author: dba, content: Partitioned by month. }
  - { id: plain, type: compute/service, displayName: Plain, position: { x: 400, y: 200 } }
  - { id: pay, ref: pay.yaml, position: { x: 400, y: 0 } }
  - id: gw
    type: network/api-gateway
    displayName: Gateway
    position: { x: 0, y: 400 }
    notes:
      - { author: ops, content: Rate limits per tenant. }
  - id: dia
    type: legacy/diamond
    displayName: ${LONG_NAME}
    position: { x: 400, y: 400 }
    notes:
      - { author: ops, content: A legacy outline. }
    codeRefs: [legacy.ts]
  - id: pill
    type: legacy/badge
    displayName: ${LONG_NAME}
    position: { x: 0, y: 600 }
    notes:
      - { author: ops, content: A legacy outline. }
    codeRefs: [legacy.ts]
`;

const PAY = `id: pay
type: compute/service
displayName: Payments
nodes:
  - { id: gateway, type: compute/service, position: { x: 0, y: 0 } }
  - { id: ledger, ref: ledger.yaml, position: { x: 0, y: 200 } }
`;

const LEDGER = `id: ledger
type: compute/service
displayName: Ledger
nodes:
  - { id: book, type: data/database, position: { x: 0, y: 0 } }
`;

const FILES = {
  ...legacyShapeFiles('legacy', ['diamond', 'badge']),
  'archcanvas/main.yaml': ROOT,
  'archcanvas/pay.yaml': PAY,
  'archcanvas/ledger.yaml': LEDGER,
};

const wrapper = (page: Page, id: string) => page.locator(`[data-testid="main-canvas"] .react-flow__node[data-id="${id}"]`);
const nodeOf = (page: Page, id: string) => wrapper(page, id).locator('.arch-node');
const icon = (node: Locator, kind: string) => node.locator(`[data-badge="${kind}"]`);
const more = (node: Locator) => node.locator('.arch-node-badge-more');
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: false });

/** Boxes in the node's own CSS px, measured from its left edge. */
const geometry = (node: Locator) =>
  node.evaluate((el: HTMLElement) => {
    const n = el.getBoundingClientRect();
    const zoom = n.width / el.offsetWidth;
    const x = (v: number) => (v - n.left) / zoom;
    const name = el.querySelector('.arch-node-header-name')!;
    const range = document.createRange();
    range.selectNodeContents(name);
    const mark = el.querySelector('.arch-node-badge-more')!.getBoundingClientRect();
    const icons = [...el.querySelectorAll('[data-badge]')].map((b) => b.getBoundingClientRect());
    return {
      width: el.offsetWidth,
      nameRight: x(name.getBoundingClientRect().right),
      textRight: x(range.getBoundingClientRect().right),
      markLeft: x(mark.left),
      markRight: x(mark.right),
      iconsLeft: x(Math.min(...icons.map((r) => r.left))),
      iconsRight: x(Math.max(...icons.map((r) => r.right))),
      mask: getComputedStyle(name).maskImage,
    };
  });

/** Moves the pointer onto the empty canvas, off every node. */
const pointAway = (page: Page) => page.mouse.move(5, 5);

test.describe('Corner icons', { tag: '@view' }, () => {
  test.skip(({ hasTouch }) => hasTouch, 'Pointing shows the icons only where the pointer can hover; the touch block below covers touch screens');

  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await openMemoryProject(page, FILES, 'icons');
    await expect(nodeOf(page, 'pay')).toBeVisible();
    await pointAway(page);
    await waitForViewportToSettle(page);
  });

  test('at rest a node shows one "…", and a node without icons shows nothing', async ({ page }) => {
    const dlq = nodeOf(page, 'dlq');
    await expect(more(dlq)).toBeVisible();
    await expect(icon(dlq, 'notes')).toBeHidden();
    await expect(icon(dlq, 'codeRefs')).toBeHidden();
    await expect(more(nodeOf(page, 'pay'))).toBeVisible();
    await expect(icon(nodeOf(page, 'pay'), 'children')).toBeHidden();
    await expect(nodeOf(page, 'plain').locator('.arch-node-badges')).toHaveCount(0);
  });

  test('pointing at a node shows its icons in place of the "…", at the same width, and pointing away hides them', async ({ page, browserName }) => {
    test.skip(webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);
    const dlq = nodeOf(page, 'dlq');
    const rest = await geometry(dlq);

    await dlq.hover();
    await expect(icon(dlq, 'notes')).toBeVisible();
    await expect(icon(dlq, 'codeRefs')).toBeVisible();
    await expect(more(dlq)).toBeHidden();
    await page.waitForTimeout(250); // the icons' slide
    const open = await geometry(dlq);
    expect(open.width).toBe(rest.width);
    // The right-most icon takes the "…"'s place; two icons and the gap between them: 18 + 3 + 18.
    expect(open.iconsRight).toBeCloseTo(rest.markRight, 1);
    expect(open.iconsRight - open.iconsLeft).toBeCloseTo(39, 1);

    await pointAway(page);
    await expect(more(dlq)).toBeVisible();
    await expect(icon(dlq, 'notes')).toBeHidden();
  });

  test('a selected node keeps its icons open', async ({ page }) => {
    const db = nodeOf(page, 'db');
    await db.locator('.arch-node-header-name').click();
    await expect(db).toHaveClass(/\bselected\b/);
    await pointAway(page);
    await expect(icon(db, 'notes')).toBeVisible();
    await expect(more(db)).toBeHidden();
  });

  test('a long name runs up to the "…" at rest, and fades out where the open icons cover it', async ({ page, browserName }) => {
    test.skip(webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);
    const dlq = nodeOf(page, 'dlq');
    const rest = await geometry(dlq);
    // At rest the name is whole, 6px clear of the "…", and nothing hides any of it.
    expect(rest.textRight).toBeLessThanOrEqual(rest.markLeft - 6 + 0.5);
    expect(rest.mask).toBe('none');

    await dlq.hover();
    await page.waitForTimeout(250);
    const open = await geometry(dlq);
    // The name reaches under the open icons, so this case is the one the fade is for.
    expect(open.textRight).toBeGreaterThan(open.iconsLeft - 6);
    // The fade spans the 21px the second icon adds, less the 6px gap: from the name's right edge,
    // gone for 15px (to where the icons begin), then fading in across the gap to fully drawn.
    expect(open.mask).toBe('linear-gradient(to left, rgba(0, 0, 0, 0) 15px, rgb(0, 0, 0) 21px)');
    expect(open.nameRight - 15).toBeCloseTo(open.iconsLeft, 0);
  });

  test('a click on the notes icon selects the node and opens its Notes tab, whatever the panel showed', async ({ page }) => {
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_uiStore__.getState().setRightPanelMode('entities');
    });
    const dlq = nodeOf(page, 'dlq');
    await dlq.hover();
    await icon(dlq, 'notes').click();

    await expect(dlq).toHaveClass(/\bselected\b/);
    await expect(page.locator('[data-testid="main-canvas"] .arch-node.selected')).toHaveCount(1);
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Run by hand after an outage.')).toBeVisible();
  });

  test('a click on the code icon opens the Code tab', async ({ page }) => {
    const dlq = nodeOf(page, 'dlq');
    await dlq.hover();
    await icon(dlq, 'codeRefs').click();
    await expect(tab(page, 'code')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('services/orders/src/replay.ts')).toBeVisible();
  });

  test("a click on a subsystem's count opens the subsystem", async ({ page }) => {
    const pay = nodeOf(page, 'pay');
    await pay.hover();
    await expect(icon(pay, 'children')).toHaveText('2');
    await expect(icon(pay, 'children')).toHaveAccessibleName('Open Payments (2 nodes inside)');
    await icon(pay, 'children').click();
    await expect(page.locator('[data-testid="breadcrumb"]')).toContainText('Payments');
    await expect(wrapper(page, 'gateway')).toBeVisible();
  });

  test('a Shift-click on an icon adds the node to the selection and opens nothing', async ({ page }) => {
    await nodeOf(page, 'db').locator('.arch-node-header-name').click();
    const dlq = nodeOf(page, 'dlq');
    await dlq.hover();
    await icon(dlq, 'notes').click({ modifiers: ['Shift'] });
    await expect(page.locator('[data-testid="main-canvas"] .arch-node.selected')).toHaveCount(2);
    await expect(page.getByText('2 items selected')).toBeVisible();
  });

  test('with the keyboard: reaching a node shows its icons; once Enter selects it, Tab moves into them and Enter or Space opens one', async ({ page }) => {
    const dlq = nodeOf(page, 'dlq');
    // Reach the node by keyboard: from the next node, one Shift-Tab back.
    await wrapper(page, 'db').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(wrapper(page, 'dlq')).toBeFocused();
    await expect(icon(dlq, 'notes')).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(dlq).toHaveClass(/\bselected\b/);
    await page.keyboard.press('Tab');
    await expect(icon(dlq, 'notes')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Tab');
    await expect(icon(dlq, 'codeRefs')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(tab(page, 'code')).toHaveAttribute('aria-selected', 'true');
  });

  test('diving in from the keyboard keeps focus on the canvas, so Tab carries on inside it', async ({ page }) => {
    // Reach the subsystem by keyboard: from the next node, one Shift-Tab back.
    await wrapper(page, 'gw').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(wrapper(page, 'pay')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(icon(nodeOf(page, 'pay'), 'children')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-testid="breadcrumb"]')).toContainText('Payments');
    await expect(wrapper(page, 'gateway')).toBeVisible();

    const canvas = page.getByTestId('main-canvas');
    await expect(canvas).toBeFocused();
    // Reached by keyboard, so it shows where focus is.
    expect(await canvas.evaluate((el) => [el.matches(':focus-visible'), getComputedStyle(el).outlineStyle, getComputedStyle(el).outlineWidth])).toEqual([true, 'solid', '2px']);
    await page.keyboard.press('Tab');
    expect(await canvas.evaluate((el) => el !== document.activeElement && el.contains(document.activeElement))).toBe(true);
  });

  test('Tab from a node that is shown but not selected skips its icons and reaches the next node', async ({ page }) => {
    await wrapper(page, 'db').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(wrapper(page, 'dlq')).toBeFocused();
    await expect(icon(nodeOf(page, 'dlq'), 'notes')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(wrapper(page, 'db')).toBeFocused();
  });

  test('after a box selection, a click on an icon still opens it', async ({ page }) => {
    const db = (await wrapper(page, 'db').boundingBox())!;
    const dlq = (await wrapper(page, 'dlq').boundingBox())!;
    // A box from the empty pane, round the two nodes on the left (the long-named one is wider).
    const right = Math.max(db.x + db.width, dlq.x + dlq.width) + 12;
    await drag(page, { x: right, y: db.y + db.height + 12 }, { x: dlq.x - 12, y: dlq.y - 12 });
    await expect(page.locator('[data-testid="main-canvas"] .arch-node.selected')).toHaveCount(2);
    await expect(page.locator('[data-testid="main-canvas"] .react-flow__nodesselection-rect')).toHaveCount(1);
    const node = nodeOf(page, 'dlq');
    await expect(icon(node, 'notes')).toBeVisible();
    await icon(node, 'notes').click();
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText('Run by hand after an outage.')).toBeVisible();
  });

  test('a click that wobbles a pixel between press and release still opens the icon', async ({ page }) => {
    const node = nodeOf(page, 'dlq');
    await node.hover();
    const box = (await icon(node, 'codeRefs').boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 1, y);
    await page.mouse.up();
    await expect(tab(page, 'code')).toHaveAttribute('aria-selected', 'true');
  });

  test('a short name in an outline that centres its text stays beside its type icon', async ({ page }) => {
    const gw = nodeOf(page, 'gw');
    const gap = await gw.evaluate((el: HTMLElement) => {
      const icon = el.querySelector('.arch-node-header-icon')!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el.querySelector('.arch-node-header-name')!);
      const zoom = el.getBoundingClientRect().width / el.offsetWidth;
      return (range.getBoundingClientRect().left - icon.right) / zoom;
    });
    // The header's 6px gap, as on a node without icons.
    expect(gap).toBeCloseTo(6, 0);
  });

  for (const [id, shape] of [['dia', 'diamond'], ['pill', 'badge']] as const) {
    test(`the ${shape} outline, which centres its title, keeps room for every icon: open, they never meet the name`, async ({ page }) => {
      const node = nodeOf(page, id);
      await expect(node).toHaveClass(new RegExp(`\\bnode-shape-${shape}\\b`));
      await node.hover();
      await page.waitForTimeout(250);
      const open = await geometry(node);
      expect(open.mask).toBe('none');
      expect(open.textRight).toBeLessThanOrEqual(open.iconsLeft - 6 + 0.5);
    });
  }

  test('with reduced motion, a double-click on a count dives one level, not two', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const pay = nodeOf(page, 'pay');
    await pay.hover();
    const count = (await icon(pay, 'children').boundingBox())!;
    await page.mouse.move(count.x + count.width / 2, count.y + count.height / 2);
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.up({ clickCount: 1 });
    await expect(page.locator('[data-testid="breadcrumb"]')).toContainText('Payments');

    // The same double-click's second press lands on the canvas just opened, here on a nested
    // subsystem's count: it opens nothing, and the double-click doesn't dive again.
    const ledger = nodeOf(page, 'ledger');
    await ledger.hover();
    const inner = (await icon(ledger, 'children').boundingBox())!;
    await page.mouse.move(inner.x + inner.width / 2, inner.y + inner.height / 2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(500);
    await expect(page.locator('[data-testid="breadcrumb"]')).not.toContainText('Ledger');
    await expect(wrapper(page, 'gateway')).toBeVisible();
  });

  test('zoomed far out, the corner is hidden, "…" included, and so are a selected node\'s icons', async ({ page }) => {
    const db = nodeOf(page, 'db');
    await db.locator('.arch-node-header-name').click();
    await pointAway(page);
    await expect(icon(db, 'notes')).toBeVisible();
    const canvas = page.getByTestId('main-canvas');
    await canvas.evaluate((el) => {
      el.classList.remove('zoom-tier-close', 'zoom-tier-medium', 'zoom-tier-far');
      el.classList.add('zoom-tier-far');
    });
    await expect(more(nodeOf(page, 'dlq'))).toBeHidden();
    await expect(icon(db, 'notes')).toBeHidden();
  });

  /** Each icon's `translate`, by kind. */
  const translates = (node: Locator) =>
    node.locator('[data-badge]').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.getAttribute('data-badge'), getComputedStyle(el).translate])));

  test('at rest each icon waits under the "…" and slides out to its place, back in when closing', async ({ page }) => {
    const dlq = nodeOf(page, 'dlq');
    // The code icon takes the "…"'s place; the notes icon, one place further left, waits 21px right.
    expect(await translates(dlq)).toEqual({ notes: '21px', codeRefs: '0px' });
    const transition = await icon(dlq, 'notes').evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(transition).toContain('translate');
    // Polled, not read after a fixed wait: on a busy machine the slide's last frame can come late.
    await dlq.hover();
    await expect.poll(() => translates(dlq)).toEqual({ notes: '0px', codeRefs: '0px' });
    await pointAway(page);
    await expect.poll(() => translates(dlq)).toEqual({ notes: '21px', codeRefs: '0px' });
    await expect(icon(dlq, 'notes')).toBeHidden();
  });

  test('with reduced motion the icons only fade, in place', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const dlq = nodeOf(page, 'dlq');
    // The icons settle from where they waited.
    await expect.poll(() => translates(dlq)).toEqual({ notes: 'none', codeRefs: 'none' });
    await dlq.hover();
    await expect(icon(dlq, 'notes')).toBeVisible();
    expect(await translates(dlq)).toEqual({ notes: 'none', codeRefs: 'none' });
    const nameTransition = await dlq.locator('.arch-node-header-name').evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(nameTransition).toBe('0s');
  });
});

test.describe('Corner icons on a touch screen', { tag: '@view' }, () => {
  test.use({ hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await gotoApp(page);
    await openMemoryProject(page, FILES, 'icons');
    await expect(nodeOf(page, 'pay')).toBeVisible();
    await waitForViewportToSettle(page);
  });

  test('the first tap on the "…" selects the node and shows its icons; a tap on an icon opens it', async ({ page }) => {
    expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(false);
    const dlq = nodeOf(page, 'dlq');
    // The "…" takes no events itself: a tap there lands on the node.
    const mark = (await more(dlq).boundingBox())!;
    await page.touchscreen.tap(mark.x + mark.width / 2, mark.y + mark.height / 2);
    await expect(dlq).toHaveClass(/\bselected\b/);
    await expect(icon(dlq, 'notes')).toBeVisible();
    // The tap selected the node and opened nothing.
    await expect(tab(page, 'code')).not.toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'notes')).not.toHaveAttribute('aria-selected', 'true');

    // The icon now where the "…" was, tapped straight after: the two taps make a double-tap.
    await icon(dlq, 'codeRefs').tap();
    await expect(tab(page, 'code')).toHaveAttribute('aria-selected', 'true');
    await icon(dlq, 'notes').tap();
    await expect(tab(page, 'notes')).toHaveAttribute('aria-selected', 'true');
  });
});
