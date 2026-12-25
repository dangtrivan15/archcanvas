import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { events, openDemo } from './helpers';

/**
 * The harness itself: the demo host page mounts the box from source and the box comes up, on both engines, on the
 * hostile page and on the neutral one. The claims the box makes are the other specs'.
 */

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

/** The default page: `ready` once, with this contract and this build's version; the menubar in the box's shadow root; the host's own button still works. */
async function walkDefaultPage(page: Page): Promise<void> {
  await openDemo(page);
  expect((await events(page)).filter((event) => event.type === 'ready')).toEqual([
    { type: 'ready', contractVersion: 1, version },
  ]);

  await expect(page.locator('#box').getByRole('menubar')).toBeVisible();
  const where = await page.evaluate(() => ({
    inShadow: !!document.querySelector('#box > div')?.shadowRoot?.querySelector('[role="menubar"]'),
    inPage: !!document.querySelector('[role="menubar"]'),
  }));
  expect(where).toEqual({ inShadow: true, inPage: false });

  const button = page.locator('#host-button');
  await button.click();
  await button.click();
  await expect(button).toHaveText('Host button (2)');
}

test('(a) the default page reaches ready, with the box in its shadow root and the host still working', async ({ page }) => {
  await walkDefaultPage(page);
});

test('(b) the neutral page reaches ready too, with none of the host page styles', async ({ page }) => {
  await openDemo(page, 'neutral=1');
  expect((await events(page)).filter((event) => event.type === 'ready')).toHaveLength(1);
  await expect(page.locator('#box').getByRole('menubar')).toBeVisible();
  expect(await page.evaluate(() => document.styleSheets.length)).toBe(0);
});

test('(c) the default page throws nothing and logs no console error', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console.error: ${message.text()}`);
  });
  await walkDefaultPage(page);
  // A face that fails to load reports late: wait for every face the page has started loading.
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  expect(problems).toEqual([]);
});

test('(d) the default page sets magenta on its root for names the sheet reads through style() as well as var()', async ({ page }) => {
  await openDemo(page);
  const root = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    // `--_open` is read only in `@container style(--_open: 1)`; `--node-instance-bg` only through var().
    return { open: style.getPropertyValue('--_open').trim(), nodeBg: style.getPropertyValue('--node-instance-bg').trim() };
  });
  expect(root).toEqual({ open: '#f0f', nodeBg: '#f0f' });
});
