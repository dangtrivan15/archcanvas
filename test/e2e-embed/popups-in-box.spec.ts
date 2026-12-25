import { expect, test, type Locator, type Page } from '@playwright/test';
import { boxRoot, canvas, clickEmptyCanvas, focusInBox, openAppearance, openDemo, settledTransform } from './helpers';

/**
 * The box's pop-ups are the box's: each draws in its shadow root and inside its rect, a dialog dims the box and not
 * the page, and while one is open the host page scrolls, takes clicks and keeps its accessibility tree. A click on the
 * host page dismisses it.
 */

/** How many elements `selector` matches in the box's shadow root, and on the page outside it. */
const whereIs = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector('#box > div')!.shadowRoot!;
    return { inBox: root.querySelectorAll(selector).length, onPage: document.querySelectorAll(selector).length };
  }, selector);

/** Subpixel layout: a rect "within" another may overhang it by this much. */
const SUBPIXEL = 0.5;

async function expectWithinBox(page: Page, popup: Locator): Promise<void> {
  const [rect, box] = await Promise.all([popup.boundingBox(), boxRoot(page).boundingBox()]);
  expect(rect!.width * rect!.height).toBeGreaterThan(0);
  expect(rect!.x).toBeGreaterThanOrEqual(box!.x - SUBPIXEL);
  expect(rect!.y).toBeGreaterThanOrEqual(box!.y - SUBPIXEL);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(box!.x + box!.width + SUBPIXEL);
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(box!.y + box!.height + SUBPIXEL);
}

const box = (page: Page) => page.locator('#box');
const menubarItem = (page: Page, name: string) => box(page).getByRole('menubar').getByText(name, { exact: true });
const palettePanel = (page: Page) => box(page).locator('[cmdk-input]').locator('xpath=..');

/** Opens the command palette by ⌘K (Ctrl+K off a Mac), with focus on the canvas and no menu open. */
async function openPaletteByKey(page: Page): Promise<Locator> {
  await clickEmptyCanvas(page);
  await page.keyboard.press('ControlOrMeta+k');
  const input = box(page).getByPlaceholder(/Type a command or search/);
  await expect(input).toBeVisible();
  return input;
}

/** Radix's focus guards on the page outside the box, and in the box's shadow root. */
const guards = (page: Page) =>
  page.evaluate(() => ({
    page: document.querySelectorAll('[data-radix-focus-guard]').length,
    box: document.querySelector('#box > div')!.shadowRoot!.querySelectorAll('[data-radix-focus-guard]').length,
  }));
const bodyChildren = (page: Page) =>
  page.evaluate(() => [...document.body.children].map((el) => el.outerHTML.slice(0, 80)));

test.describe('(a) each pop-up draws in the box\'s shadow root, inside the box', () => {
  for (const name of ['File', 'View']) {
    test(`the ${name} menu`, async ({ page }) => {
      await openDemo(page);
      await menubarItem(page, name).click();
      const menu = box(page).getByRole('menu');
      await expect(menu).toBeVisible();
      expect(await whereIs(page, '[role="menu"]')).toEqual({ inBox: 1, onPage: 0 });
      await expectWithinBox(page, menu);
    });
  }

  test('a toolbar button\'s tooltip', async ({ page }) => {
    await openDemo(page);
    await box(page).locator('button.toolbar-button').first().hover();
    const tooltip = box(page).locator('[data-slot="tooltip-content"]');
    await expect(tooltip).toBeVisible();
    expect(await whereIs(page, '[data-slot="tooltip-content"]')).toEqual({ inBox: 1, onPage: 0 });
    await expectWithinBox(page, tooltip);
  });

  test('the Export dialog', async ({ page }) => {
    await openDemo(page);
    await menubarItem(page, 'File').click();
    await box(page).getByRole('menuitem', { name: 'Export…' }).click();
    const dialog = box(page).getByRole('dialog');
    await expect(dialog).toBeVisible();
    expect(await whereIs(page, '[role="dialog"]')).toEqual({ inBox: 1, onPage: 0 });
    await expectWithinBox(page, dialog);
  });

  test('the Appearance dialog', async ({ page }) => {
    await openDemo(page);
    const dialog = await openAppearance(page);
    expect(await whereIs(page, '[role="dialog"]')).toEqual({ inBox: 1, onPage: 0 });
    await expectWithinBox(page, dialog);
  });

  test('the command palette', async ({ page }) => {
    await openDemo(page);
    await openPaletteByKey(page);
    expect(await whereIs(page, '[cmdk-root]')).toEqual({ inBox: 1, onPage: 0 });
    await expectWithinBox(page, palettePanel(page));
  });

  test('a node\'s context menu, which opens at the pointer', async ({ page }) => {
    await openDemo(page);
    await settledTransform(page);
    const node = (await canvas(page).locator('.react-flow__node[data-id="web"]').boundingBox())!;
    const at = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
    await page.mouse.click(at.x, at.y, { button: 'right' });
    const menu = box(page).getByTestId('context-menu');
    await expect(menu).toBeVisible();
    expect(await whereIs(page, '[data-testid="context-menu"]')).toEqual({ inBox: 1, onPage: 0 });
    await expectWithinBox(page, menu);
    const rect = (await menu.boundingBox())!;
    expect(Math.abs(rect.x - at.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(rect.y - at.y)).toBeLessThanOrEqual(1);
  });
});

test('(b) an open dialog\'s dim covers the box, and only the box', async ({ page }) => {
  await openDemo(page);
  await openAppearance(page);
  const [dim, root] = await Promise.all([
    box(page).locator('[data-slot="dialog-overlay"]').boundingBox(),
    boxRoot(page).boundingBox(),
  ]);
  for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(dim![side] - root![side]), side).toBeLessThanOrEqual(1);
});

test('(c) the palette centres on a box the host placed off the window\'s centre', async ({ page }) => {
  await openDemo(page);
  // The host's own layout moves the box right of the window's centre.
  await page.locator('#box').evaluate((el) => {
    el.style.marginLeft = '320px';
  });
  await openPaletteByKey(page);
  const [panel, root] = await Promise.all([palettePanel(page).boundingBox(), boxRoot(page).boundingBox()]);
  const windowCentre = page.viewportSize()!.width / 2;
  expect(Math.abs(root!.x + root!.width / 2 - windowCentre)).toBeGreaterThan(100);
  expect(Math.abs(panel!.x + panel!.width / 2 - (root!.x + root!.width / 2))).toBeLessThanOrEqual(2);
});

test('(d) the palette opened by ⌘K with no menu open puts its own focus guards in the shadow root', async ({ page }) => {
  await openDemo(page);
  const before = await bodyChildren(page);
  await openPaletteByKey(page);
  expect.soft(await guards(page)).toEqual({ page: 0, box: 2 });
  expect.soft(await bodyChildren(page)).toEqual(before);
  await page.keyboard.press('Escape');
  await expect(box(page).locator('[cmdk-root]')).toHaveCount(0);
  expect(await guards(page)).toEqual({ page: 0, box: 0 });
});

// The pointer route to the palette, beside (d)'s key route. As the guards go in, focus is inside the box: on the clicked
// button in Chromium, and on the box itself in WebKit, which focuses no clicked button.
test('(e) the palette opened from the toolbar on a fresh page puts its focus guards in the shadow root', async ({ page }) => {
  await openDemo(page);
  const before = await bodyChildren(page);
  await box(page).getByRole('button', { name: /^Search/ }).click();
  await expect(box(page).getByPlaceholder(/Type a command or search/)).toBeVisible();
  expect.soft(await guards(page)).toEqual({ page: 0, box: 2 });
  expect.soft(await bodyChildren(page)).toEqual(before);
});

test('(f) with a dialog open the host page scrolls, keeps its accessibility tree, and its <body> is untouched', async ({ page }) => {
  await openDemo(page);
  const dialog = await openAppearance(page);
  await page.evaluate(() => window.scrollBy(0, 200));
  // Each is its own property of the page; a bite shows every one that breaks.
  expect.soft(await page.evaluate(() => window.scrollY)).toBe(200);
  expect.soft(await page.evaluate(() => [...document.querySelectorAll('[aria-hidden]')].map((el) => el.outerHTML.slice(0, 80)))).toEqual([]);
  expect.soft(await page.evaluate(() => document.body.style.pointerEvents)).toBe('');
  expect.soft(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe('hidden');
  await expect(dialog).toBeVisible();
});

test.describe('(g) a click on the host page dismisses the pop-up and counts on the host', () => {
  /** Where focus is on the page: the host's button, `body`, or (focus inside the box) the shadow host's tag. */
  const pageFocus = (page: Page) =>
    page.evaluate(() => {
      const el = document.activeElement;
      return el === document.body ? 'body' : el?.id ? `#${el.id}` : el?.tagName;
    });
  // A clicked button takes focus in Chromium and in Linux WebKit; macOS WebKit (Safari's convention) focuses none,
  // so focus falls to <body> there. Neither leaves it in the box.
  const focusAfterHostClick = (browserName: string) =>
    browserName === 'webkit' && process.platform === 'darwin' ? 'body' : '#host-button';
  /** Where focus is once a pop-up's own focus restore would have run: Radix restores it on a timer after unmount. */
  const settledFocus = async (page: Page) => {
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
    return pageFocus(page);
  };

  test('the Appearance dialog', async ({ page, browserName }) => {
    await openDemo(page);
    const dialog = await openAppearance(page);
    await page.locator('#host-button').click();
    await expect(page.locator('#host-button')).toHaveText('Host button (1)');
    await expect(dialog).toHaveCount(0);
    expect(await settledFocus(page)).toBe(focusAfterHostClick(browserName));
  });

  test('the command palette, opened with focus on the canvas', async ({ page, browserName }) => {
    await openDemo(page);
    const input = await openPaletteByKey(page);
    await page.locator('#host-button').click();
    await expect(page.locator('#host-button')).toHaveText('Host button (1)');
    await expect(input).toHaveCount(0);
    expect(await settledFocus(page)).toBe(focusAfterHostClick(browserName));
  });
});

test('(h) on a scrolled host page, a menubar menu still opens right under its trigger', async ({ page }) => {
  await openDemo(page);
  const top = (await boxRoot(page).boundingBox())!.y;
  await page.evaluate(() => window.scrollTo(0, 100));
  expect((await boxRoot(page).boundingBox())!.y).toBeCloseTo(top - 100, 0);

  const trigger = menubarItem(page, 'View');
  await trigger.click();
  const menu = box(page).getByRole('menu');
  await expect(menu).toBeVisible();
  const [at, rect] = await Promise.all([trigger.boundingBox(), menu.boundingBox()]);
  // MenubarContent opens 8 px below its trigger, its start 4 px left of the trigger's (menubar.tsx).
  expect(Math.abs(rect!.y - (at!.y + at!.height + 8))).toBeLessThanOrEqual(2);
  expect(Math.abs(rect!.x - (at!.x - 4))).toBeLessThanOrEqual(2);
});

test('(i) in a menu, the arrows move one item at a time, a letter goes to the next item it starts, Escape closes', async ({ page }) => {
  await openDemo(page);
  // The View menu: in a view-only box the File menu holds one item.
  await menubarItem(page, 'View').click();
  await expect(box(page).getByRole('menu')).toBeVisible();
  await expect.poll(async () => (await focusInBox(page))?.role).toBe('menu');

  const focusedItem = async () => (await focusInBox(page))?.text;
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedItem).toMatch(/^Toggle Left Panel/);
  await page.keyboard.press('ArrowDown');
  await expect.poll(focusedItem).toMatch(/^Toggle Right Panel/);
  // The next T after the focused item, not the first T in the menu.
  await page.keyboard.press('t');
  await expect.poll(focusedItem).toMatch(/^Toggle Status Bar/);

  await page.keyboard.press('Escape');
  await expect(box(page).getByRole('menu')).toHaveCount(0);
});
