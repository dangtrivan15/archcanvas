import { expect, test, type Locator, type Page } from '@playwright/test';
import { openAppearance, openDemo } from './helpers';

/**
 * The wall from the outside in: the same box computes the same styles on the hostile page as on `?neutral=1`, which
 * has none of the host's CSS. A difference is something the host page reached in with: a rule, an inherited style, a
 * custom property, its `@property` registrations, its 10 px root font size, or its own face named Inter.
 */

const SIDES = ['top', 'right', 'bottom', 'left'];
const PROPERTIES = [
  // text
  'font-family', 'font-size', 'letter-spacing', 'line-height', 'color',
  // box
  'background-color', ...SIDES.flatMap((side) => [`border-${side}-style`, `border-${side}-width`]), 'box-shadow',
  // SVG
  'fill', 'stroke',
];

/** The elements read at rest, each by a selector inside the box (Playwright's CSS reaches into its shadow root). */
const AT_REST = {
  menubar: '[role="menubar"]',
  'menubar trigger': '[role="menubar"] [role="menuitem"]',
  'toolbar button': 'button.toolbar-button',
  'toolbar icon': 'button.toolbar-button svg',
  'node name': '.react-flow__node[data-id="web"] .arch-node-header-name',
  'node face': '.react-flow__node[data-id="web"] .arch-node',
  'edge path': '.react-flow__edge-path',
  'status bar text': '[data-testid="status-bar"] span',
};

type Styles = Record<string, string>;

const box = (page: Page) => page.locator('#box');

/** `properties` as `el` computes them, each as the browser serializes it. */
const computed = (el: Locator, properties: string[]): Promise<Styles> =>
  el.evaluate((node, names) => {
    const style = getComputedStyle(node);
    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
  }, properties);

/** Every element's styles on the page as `query` opens it: those at rest, then a dialog's title and a tooltip. */
async function readBox(page: Page, query: string): Promise<Record<string, Styles>> {
  await openDemo(page, query);
  const read: Record<string, Styles> = {};
  for (const [name, selector] of Object.entries(AT_REST)) {
    read[name] = await computed(box(page).locator(selector).first(), PROPERTIES);
  }
  read.menubar.height = (await computed(box(page).locator(AT_REST.menubar), ['height'])).height;

  const dialog = await openAppearance(page);
  read['dialog title'] = await computed(dialog.locator('[data-slot="dialog-title"]'), PROPERTIES);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await box(page).locator(AT_REST['toolbar button']).first().hover();
  const tooltip = box(page).locator('[data-slot="tooltip-content"]');
  await expect(tooltip).toBeVisible();
  read.tooltip = await computed(tooltip, PROPERTIES);
  read['tooltip arrow'] = await computed(tooltip.locator('svg').first(), PROPERTIES);
  return read;
}

test('(a) every element read computes the same styles on the hostile page as on the neutral one', async ({ page, context }) => {
  const hostile = await readBox(page, '');
  const neutral = await readBox(await context.newPage(), 'neutral=1');
  expect(Object.keys(hostile)).toEqual([...Object.keys(AT_REST), 'dialog title', 'tooltip', 'tooltip arrow']);
  expect(hostile).toEqual(neutral);
});

test("(b) the menubar is 36 px tall on both pages, though the hostile page's root font size is 10 px", async ({ page, context }) => {
  const heights: number[] = [];
  for (const [p, query] of [[page, ''], [await context.newPage(), 'neutral=1']] as const) {
    await openDemo(p, query);
    expect((await computed(p.locator('html'), ['font-size']))['font-size']).toBe(query === '' ? '10px' : '16px');
    heights.push((await box(p).locator(AT_REST.menubar).boundingBox())!.height);
  }
  expect(heights).toEqual([36, 36]);
});

test("(c) the box's text is set in its own Inter, loaded on the page, not in the host's face of that name", async ({ page }) => {
  await openDemo(page);
  await expect
    .poll(() =>
      page.evaluate(() => ({
        check: document.fonts.check('16px "ArchCanvas Inter"'),
        // Chromium keeps a family's quotes, WebKit drops them. With no face of the name, check() would be true too.
        loaded: [...document.fonts].some(
          (face) => face.family.replace(/^"(.*)"$/, '$1') === 'ArchCanvas Inter' && face.status === 'loaded',
        ),
      })),
    )
    .toEqual({ check: true, loaded: true });
  const family = (await computed(box(page).locator(AT_REST['node name']), ['font-family']))['font-family'];
  expect(family.startsWith('"ArchCanvas Inter"'), family).toBe(true);
});

test("(d) a bare div in the box computes neither the host's serif nor its letter-spacing", async ({ page, context }) => {
  const bare = async (p: Page, query: string) => {
    await openDemo(p, query);
    return box(p)
      .locator('.ac-root > div')
      .first()
      .evaluate((app) => {
        const div = document.createElement('div');
        div.textContent = 'bare';
        app.append(div);
        const style = getComputedStyle(div);
        const read = { family: style.fontFamily, letterSpacing: style.letterSpacing };
        div.remove();
        return read;
      });
  };
  const hostile = await bare(page, '');
  const families = hostile.family.split(',').map((family) => family.trim());
  expect(families[0]).toBe('"ArchCanvas Inter"');
  expect(families).not.toContain('serif');
  expect(hostile.letterSpacing).toBe('normal');
  expect(hostile).toEqual(await bare(await context.newPage(), 'neutral=1'));
});

test("(e) a custom property the host's * and div rules set on the box's own element stops there", async ({ page }) => {
  await openDemo(page);
  // --spacing is Tailwind's, declared by the sheet's :root rules; the hostile page floods it on :root, * and div.
  const read = await page.locator('#box > div').evaluate((host) => ({
    host: getComputedStyle(host).getPropertyValue('--spacing').trim(),
    box: getComputedStyle(host.shadowRoot!.querySelector('.ac-root')!).getPropertyValue('--spacing').trim(),
  }));
  expect(read).toEqual({ host: '#f0f', box: '4px' });
});

test("(f) the box fills the element it renders in: the shadow host and .ac-root measure the same as #box, within 1 px", async ({ page }) => {
  await openDemo(page);
  const [container, host, root] = await Promise.all([
    box(page).boundingBox(),
    box(page).locator('xpath=./div').boundingBox(),
    box(page).locator('.ac-root').boundingBox(),
  ]);
  for (const rect of [host, root]) {
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(rect![side] - container![side]), side).toBeLessThanOrEqual(1);
    }
  }
  expect(container!.width).toBeGreaterThan(100);
  expect(container!.height).toBeGreaterThan(100);
});
