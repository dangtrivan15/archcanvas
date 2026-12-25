import { expect, test, type Page } from '@playwright/test';
import { canvas, events, focusInBox, openDemo, settledTransform, transform } from './helpers';

/**
 * Click to interact, on a host page about three windows tall: until a click inside the box, the wheel scrolls the
 * page and the canvas doesn't move; the click that activates the box also does what it would have done; from then
 * the wheel pans the canvas, until a click outside the box or Tab out of it hands the wheel back.
 */

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** Puts the pointer over the canvas, in its visible part, and turns the wheel. */
async function wheelOverCanvas(page: Page, deltaY: number): Promise<void> {
  const area = (await canvas(page).boundingBox())!;
  const top = Math.max(area.y, 0);
  const bottom = Math.min(area.y + area.height, page.viewportSize()!.height);
  await page.mouse.move(area.x + area.width / 2, (top + bottom) / 2);
  await page.mouse.wheel(0, deltaY);
}

/** Waits until the page has scrolled past `from`. */
const pageScrolledFrom = (page: Page, from: number) => expect.poll(() => scrollY(page)).toBeGreaterThan(from);

/** Waits long enough for a turn of the wheel to have moved the canvas or the page: a few frames on the page's loop. */
const settleWheel = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));

test('(a) over the inactive box, the wheel scrolls the host page and the canvas stays put', async ({ page }) => {
  await openDemo(page);
  const fitted = await settledTransform(page);
  await wheelOverCanvas(page, 200);
  await settleWheel(page);
  expect(await transform(page)).toBe(fitted);
  await pageScrolledFrom(page, 0);
});

test('(a) over the inactive box, a pinch (ctrl + wheel) zooms neither the canvas nor is prevented for the host', async ({ page }) => {
  await openDemo(page);
  const fitted = await settledTransform(page);
  // Kept from a host listener that sees the event first, and read once its dispatch is over.
  await page.evaluate(() => {
    const seen: WheelEvent[] = [];
    Object.assign(window, { __wheels: seen });
    window.addEventListener('wheel', (e) => seen.push(e), { capture: true, passive: true });
  });
  await page.keyboard.down('Control');
  await wheelOverCanvas(page, -100);
  await page.keyboard.up('Control');
  await settleWheel(page);
  expect(await transform(page)).toBe(fitted);
  const wheels = await page.evaluate(() =>
    (window as unknown as { __wheels: WheelEvent[] }).__wheels.map((e) => ({ ctrlKey: e.ctrlKey, defaultPrevented: e.defaultPrevented })),
  );
  expect(wheels).toEqual([{ ctrlKey: true, defaultPrevented: false }]);
});

test('(b) one click on a node selects it, and then the wheel pans the canvas, not the page', async ({ page }) => {
  await openDemo(page);
  const fitted = await settledTransform(page);
  await canvas(page).locator('.react-flow__node[data-id="web"]').click();
  await expect.poll(async () => (await events(page)).filter((event) => event.type === 'selection').at(-1)).toEqual({
    type: 'selection',
    nodes: ['main:web'],
    edges: [],
  });

  const before = await scrollY(page);
  await wheelOverCanvas(page, 200);
  await settleWheel(page);
  expect(await scrollY(page)).toBe(before);
  await expect.poll(() => transform(page)).not.toBe(fitted);
});

test('(c) a click on the host\'s paragraph hands the wheel back to the page', async ({ page }) => {
  await openDemo(page);
  const fitted = await settledTransform(page);
  await canvas(page).locator('.react-flow__node[data-id="web"]').click();
  await wheelOverCanvas(page, 200);
  await expect.poll(() => transform(page)).not.toBe(fitted);

  await page.locator('.host-header p').click();
  const before = await scrollY(page);
  await wheelOverCanvas(page, 200);
  await pageScrolledFrom(page, before);
});

test('(d) Tab out of the box to the host\'s next field hands the wheel back to the page', async ({ page }) => {
  await openDemo(page);
  const fitted = await settledTransform(page);
  await canvas(page).locator('.react-flow__node[data-id="web"]').click();
  await wheelOverCanvas(page, 200);
  const panned = await settledTransform(page);
  expect(panned).not.toBe(fitted);

  // Tab through the box's own controls until focus leaves it.
  for (let presses = 0; (await focusInBox(page)) !== null; presses++) {
    expect(presses, 'Tab never left the box').toBeLessThan(80);
    await page.keyboard.press('Tab');
  }
  await expect(page.locator('#host-after-box')).toBeFocused();

  const before = await scrollY(page);
  await wheelOverCanvas(page, 200);
  await settleWheel(page);
  expect(await transform(page)).toBe(panned);
  await pageScrolledFrom(page, before);
});

test('(e) a click on the status bar, a spot that takes no focus, activates the box: the wheel pans the canvas', async ({ page }) => {
  await openDemo(page);
  const fitted = await settledTransform(page);
  await page.locator('#box').getByTestId('status-bar').getByText(/^ArchCanvas v/).click();

  const before = await scrollY(page);
  await wheelOverCanvas(page, 200);
  await settleWheel(page);
  expect(await scrollY(page)).toBe(before);
  await expect.poll(() => transform(page)).not.toBe(fitted);
});
