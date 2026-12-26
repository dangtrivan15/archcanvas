import { expect, test, type Page } from '@playwright/test';
import { canvas, openAppearance, openDemo, type DemoWindow } from './helpers';

/**
 * The wall from the inside out: the host page with the box is the page without it (`?box=0`). A difference is
 * something ArchCanvas wrote to the host's page. Two writes are known and pinned rather than removed: the panel
 * library's cursor sheet, checked here, and Export's transient download link, which this spec doesn't reach.
 */

/** What the test's init script keeps, under a symbol so it adds no name to `window`. */
interface Watch {
  /** `window`'s own property names before any page script ran. */
  keys: string[];
  /** `document.adoptedStyleSheets.length` before any page script ran. */
  adopted: number;
  /** Calls to `Storage.prototype.setItem` and `getItem`, on either storage. */
  storage: { setItem: number; getItem: number };
  /** `Error.stackTraceLimit` before any page script ran: a global's property is the page's too. */
  stackTraceLimit: number | undefined;
}
const WATCH = 'archcanvas wall-out watch';

/** Snapshots `window`'s names and counts storage calls from before the page's first script. */
async function watch(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    const storage = { setItem: 0, getItem: 0 };
    const proto = Storage.prototype;
    const { setItem, getItem } = proto;
    proto.setItem = function (this: Storage, ...args: [string, string]) {
      storage.setItem++;
      return setItem.apply(this, args);
    };
    proto.getItem = function (this: Storage, ...args: [string]) {
      storage.getItem++;
      return getItem.apply(this, args);
    };
    const kept: Watch = {
      keys: Object.getOwnPropertyNames(window),
      adopted: document.adoptedStyleSheets.length,
      storage,
      stackTraceLimit: (Error as { stackTraceLimit?: number }).stackTraceLimit,
    };
    Object.defineProperty(window, Symbol.for(key), { value: kept });
  }, WATCH);
}

const watched = (page: Page): Promise<Watch> =>
  page.evaluate((key) => (window as unknown as Record<symbol, Watch>)[Symbol.for(key)], WATCH);

/** Opens the page with no box, once the host page has rendered. */
async function openWithoutBox(page: Page): Promise<void> {
  await page.goto('/?box=0');
  await expect(page.locator('#host-flow .react-flow__node').first()).toBeVisible();
}

/** The host's own elements' styles. */
const hostStyles = (page: Page) =>
  page.evaluate(() => {
    const SIDES = ['top', 'right', 'bottom', 'left'];
    const PROPERTIES = [
      'border', ...SIDES.flatMap((side) => ['color', 'style', 'width'].map((part) => `border-${side}-${part}`)),
      'background-color', 'color', 'font-size', 'font-family',
    ];
    const elements = {
      button: document.querySelector('#host-button'),
      h1: document.querySelector('h1'),
      'flow node': document.querySelector('#host-flow .react-flow__node'),
    };
    return Object.fromEntries(
      Object.entries(elements).map(([name, el]) => {
        const style = getComputedStyle(el!);
        return [name, Object.fromEntries(PROPERTIES.map((p) => [p, style.getPropertyValue(p)]))];
      }),
    );
  });

/** What the box could write to the page outside it: `<html>`'s and `<body>`'s attributes, and the page's styles. */
const pageState = (page: Page) =>
  page.evaluate(() => {
    const attributes = (el: Element) => [...el.attributes].map((a) => `${a.name}=${a.value}`);
    return {
      html: attributes(document.documentElement),
      body: attributes(document.body),
      htmlStyle: document.documentElement.style.cssText,
      bodyStyle: document.body.style.cssText,
      headStyles: document.head.querySelectorAll('style, link[rel="stylesheet"]').length,
      // WebKit lists a document's adopted sheets in document.styleSheets too. The one the box may adopt is the panel
      // library's cursor sheet, which (e) pins.
      styleSheets: [...document.styleSheets].filter((sheet) => !document.adoptedStyleSheets.includes(sheet)).length,
    };
  });

/** The names `window` has gained since before the page's first script. */
const newGlobals = async (page: Page): Promise<string[]> => {
  const { keys } = await watched(page);
  const before = new Set(keys);
  return (await page.evaluate(() => Object.getOwnPropertyNames(window))).filter((key) => !before.has(key)).sort();
};

/** `document.body`'s children, each as its tag and attributes. */
const bodyChildren = (page: Page) =>
  page.evaluate(() =>
    [...document.body.children].map((el) => [el.tagName, ...[...el.attributes].map((a) => `${a.name}=${a.value}`)].join(' ')),
  );

/** Radix's focus guards on the page outside the box, and in the box's shadow root. */
const guards = (page: Page) =>
  page.evaluate(() => ({
    page: document.querySelectorAll('[data-radix-focus-guard]').length,
    box: document.querySelector('#box > div')!.shadowRoot!.querySelectorAll('[data-radix-focus-guard]').length,
  }));

test("(a) the host page's button, heading and React Flow node keep their styles", async ({ page, context }) => {
  await openDemo(page);
  const withBox = await hostStyles(page);
  const without = await context.newPage();
  await openWithoutBox(without);
  expect(withBox).toEqual(await hostStyles(without));
  // The host's rules are in force: a box that reset them would match a page without them, too.
  expect(withBox.button['border-top-style']).toBe('solid');
  expect(withBox.button['border-top-color']).toBe('rgb(255, 0, 0)');
});

test('(b) <html>, <body> and the page\'s styles are as without the box, after ready and with a dialog open', async ({ page, context }) => {
  const without = await context.newPage();
  await openWithoutBox(without);
  const control = await pageState(without);

  await openDemo(page);
  expect(await pageState(page)).toEqual(control);
  const dialog = await openAppearance(page);
  expect(await pageState(page)).toEqual(control);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.locator('#box').locator('button.toolbar-button').first().hover();
  await expect(page.locator('#box').locator('[data-slot="tooltip-content"]')).toBeVisible();
  expect(await pageState(page)).toEqual(control);
});

test('(c) the page gains no global of its own, only the demo\'s and zod\'s registry, and keeps its Error.stackTraceLimit', async ({ page }) => {
  await watch(page);
  await openDemo(page);
  // __demo: the demo's own. __zod_globalRegistry: zod 4 shares one schema registry between every copy of zod on a page.
  const ALLOWED = ['__demo', '__zod_globalRegistry'];
  expect(await newGlobals(page)).toEqual(ALLOWED);

  const dialog = await openAppearance(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.locator('#box').locator('.react-flow__node[data-id="orders"]').dblclick();
  await expect(page.locator('#box').locator('.react-flow__node[data-id="events"]')).toBeVisible();
  expect(await newGlobals(page)).toEqual(ALLOWED);
  expect((await page.evaluate(() => Object.getOwnPropertyNames(window))).filter((key) => key.startsWith('__archcanvas'))).toEqual([]);
  // The canvas was laid out by ELK, whose compiled Java set the page's limit for its own stack traces.
  expect(await page.evaluate(() => (Error as { stackTraceLimit?: number }).stackTraceLimit)).toBe((await watched(page)).stackTraceLimit);
});

test('(d) the box never reads or writes storage', async ({ page }) => {
  await watch(page);
  const untouched = async () => {
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
    expect((await watched(page)).storage).toEqual({ setItem: 0, getItem: 0 });
  };
  await openDemo(page);
  await untouched();
  const dialog = await openAppearance(page);
  // A setting changed in the box goes to the host's settings port, which the website keeps in localStorage.
  await dialog.getByRole('button', { name: 'Wide' }).click();
  await expect(dialog.getByRole('button', { name: 'Wide' })).toHaveAttribute('aria-pressed', 'true');
  await untouched();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.locator('#box').locator('.react-flow__node[data-id="web"]').click();
  await untouched();
});

test("(e) the panel library's one cursor sheet holds no rule over the canvas, and only cursor over a separator", async ({ page }) => {
  await watch(page);
  await openDemo(page);
  const { adopted } = await watched(page);
  /**
   * The rules of the sheets adopted on the page since before its first script, each as its declarations, leaving out
   * the demo's own hostile sheet: the page adopted that one, not the box.
   */
  const added = () =>
    page.evaluate((from) => {
      const hostSheet = (window as DemoWindow).__demo?.hostSheet;
      return document.adoptedStyleSheets.slice(from).filter((sheet) => sheet !== hostSheet).map((sheet) =>
        [...sheet.cssRules].map((rule) => {
          const { style } = rule as CSSStyleRule;
          return [...style].map((name) => `${name}: ${style.getPropertyValue(name)} ${style.getPropertyPriority(name)}`.trim());
        }),
      );
    }, adopted);

  const area = (await canvas(page).boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.move(area.x + area.width / 2 + 40, area.y + area.height / 2 + 20, { steps: 5 });
  const overCanvas = await added();
  expect(overCanvas.length).toBeLessThanOrEqual(1);
  expect(overCanvas.flat()).toEqual([]);

  const separator = page.locator('#box').locator('[role="separator"]').first();
  const handle = (await separator.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2, { steps: 5 });
  await expect.poll(async () => (await added()).flat().length).toBeGreaterThan(0);
  const overSeparator = await added();
  expect(overSeparator.length).toBeLessThanOrEqual(1);
  for (const declarations of overSeparator.flat()) {
    expect(declarations.map((d) => d.split(':')[0])).toEqual(['cursor']);
  }
});

test('(f) a menu\'s and a dialog\'s focus guards go in the box\'s shadow root, never in <body>, and leave with them', async ({ page }) => {
  await openDemo(page);
  const before = await bodyChildren(page);
  expect(await guards(page)).toEqual({ page: 0, box: 0 });

  // Clicked on a fresh page, a menubar trigger takes no focus: nothing is focused when the menu's guards go in.
  const box = page.locator('#box');
  await box.getByRole('menubar').getByText('View', { exact: true }).click();
  await expect(box.getByRole('menu')).toBeVisible();
  expect(await bodyChildren(page)).toEqual(before);
  expect(await guards(page)).toEqual({ page: 0, box: 2 });
  await page.keyboard.press('Escape');
  await expect(box.getByRole('menu')).toHaveCount(0);
  expect(await guards(page)).toEqual({ page: 0, box: 0 });

  // Opened from a menu item, the dialog shares the menu's pair, which stays when the menu closes.
  const dialog = await openAppearance(page);
  expect(await bodyChildren(page)).toEqual(before);
  expect(await guards(page)).toEqual({ page: 0, box: 2 });

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await guards(page)).toEqual({ page: 0, box: 0 });
  expect(await bodyChildren(page)).toEqual(before);
});
