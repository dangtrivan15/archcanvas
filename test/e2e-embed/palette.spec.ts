import { expect, test, type Page } from '@playwright/test';
import type { Theme } from '@archcanvas/react';
import { DARK, LIGHT } from '../../demo/fixtures';
import { openDemo } from './helpers';

/**
 * The host's palette as the browser resolves it: the `--color-*` variables on `.ac-root` are what `derivePalette`
 * derives from the host's theme, the pairs it steps to a contrast target meet that target, and the host's switch to
 * its dark theme repaints the box.
 */

/** The pairs the derivation steps to their targets: a text or line, the surface it is drawn on, and its target. */
const TARGETS: [string, string, number][] = [
  ['successForeground', 'success', 4.5],
  ['warningForeground', 'warning', 4.5],
  ['infoForeground', 'info', 4.5],
  ['frameLabel', 'background', 4.5],
  ['input', 'background', 3],
  ['edgeDefault', 'background', 3],
  ['frameStrong', 'background', 3],
  ['nodeBorder', 'background', 1.5],
];

/**
 * Each token `derivePalette(theme)` gives that `.ac-root`'s resolved variable misses by more than 1/255 in a channel.
 * The browser may store a colour in another form, so both are compared as parsed RGBA. Also the names of the
 * `--color-*` variables set on `.ac-root`, and the derived tokens' names, as those variables.
 */
const mismatches = (page: Page, theme: Theme) =>
  page.evaluate(
    (theme) => {
      const demo = window.__demo!;
      const root = document.querySelector('#box > div')!.shadowRoot!.querySelector<HTMLElement>('.ac-root')!;
      const style = getComputedStyle(root);
      const variable = (token: string) => `--color-${token.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase())}`;
      const tokens = Object.entries(demo.derive(theme).tokens);
      const off = tokens.flatMap(([token, value]) => {
        const read = style.getPropertyValue(variable(token)).trim();
        const [want, got] = [demo.parseColour(value), demo.parseColour(read)];
        const channels = ['r', 'g', 'b', 'a'] as const;
        const close = got !== null && want !== null && channels.every((c) => Math.abs(got[c] - want[c]) <= 1 / 255 + 1e-9);
        return close ? [] : [`${token}: derived ${value}, resolved ${read}`];
      });
      const set = [...root.style].filter((name) => name.startsWith('--color-')).sort();
      return { off, set, derived: tokens.map(([token]) => variable(token)).sort() };
    },
    theme,
  );

/** Each target pair's contrast, measured on `.ac-root`'s resolved variables. */
const measured = (page: Page) =>
  page.evaluate(
    (pairs) => {
      const demo = window.__demo!;
      const root = document.querySelector('#box > div')!.shadowRoot!.querySelector<HTMLElement>('.ac-root')!;
      const style = getComputedStyle(root);
      const colour = (token: string) =>
        demo.parseColour(style.getPropertyValue(`--color-${token.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase())}`).trim())!;
      return pairs.map(([text, surface, target]) => ({ pair: `${text} on ${surface}`, ratio: demo.contrast(colour(text), colour(surface)), target }));
    },
    TARGETS,
  );

/** The pairs that measure below their target. */
const belowTarget = async (page: Page) =>
  (await measured(page)).filter(({ ratio, target }) => ratio < target).map(({ pair, ratio, target }) => `${pair}: ${ratio} < ${target}`);

test("(a) light: every --color-* on .ac-root is derivePalette's for the host's light palette", async ({ page }) => {
  await openDemo(page);
  const { off, set, derived } = await mismatches(page, LIGHT);
  expect(set).toEqual(derived);
  expect(set).toHaveLength(69);
  expect(off).toEqual([]);
});

test('(b) light: the pairs the derivation steps meet their contrast targets, as resolved', async ({ page }) => {
  await openDemo(page);
  expect((await measured(page)).map(({ pair }) => pair)).toHaveLength(TARGETS.length);
  expect(await belowTarget(page)).toEqual([]);
});

test("(c) dark: the host's switch to its dark palette repaints the box, as derived, and its pairs meet their targets", async ({ page }) => {
  await openDemo(page);
  await page.locator('#theme-switch').click();
  const acRoot = page.locator('#box .ac-root');
  await expect(acRoot).toHaveAttribute('data-mode', 'dark');
  expect(await acRoot.evaluate((el) => getComputedStyle(el).colorScheme)).toBe('dark');

  const background = await page.evaluate((theme) => window.__demo!.parseColour(window.__demo!.derive(theme).tokens.background), DARK);
  const menubar = await page
    .locator('#box [role="menubar"]')
    .evaluate((el) => window.__demo!.parseColour(getComputedStyle(el).backgroundColor));
  expect(menubar).toEqual(background);

  const { off, set, derived } = await mismatches(page, DARK);
  expect(set).toEqual(derived);
  expect(off).toEqual([]);
  expect(await belowTarget(page)).toEqual([]);
});

test("(d) fallback: with no palette, the variables are the built-in derivation's", async ({ page }) => {
  await openDemo(page);
  const fallback: Theme = { mode: 'light' };
  // The host's palette is in force first, so a box that ignored the change would show it.
  expect((await mismatches(page, fallback)).off).not.toEqual([]);
  await page.evaluate((theme) => window.__demo!.setTheme(theme), fallback);
  await expect.poll(async () => (await mismatches(page, fallback)).off).toEqual([]);
  expect(await belowTarget(page)).toEqual([]);
});
