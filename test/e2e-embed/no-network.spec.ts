import { readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { openDemo } from './helpers';

/**
 * The offline-renderer promise: nothing leaves the page except the bundle's own files. Every request is a `data:` or
 * `blob:` URL, or a GET on the demo's origin for a file the demo build emitted.
 */

const ORIGIN = 'http://localhost:4180';

/** Every file under `dir` as a URL path ('/assets/x.js'), the page itself as '/' too. */
function emitted(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? emitted(path.join(dir, entry.name), `${prefix}/${entry.name}`) : [`${prefix}/${entry.name}`],
  );
}

test('browsing the box requests only the bundle\'s own files, and registers no service worker', async ({ page }) => {
  const allowed = new Set(emitted(path.resolve('dist-demo')));
  allowed.add('/');
  const requests: { method: string; url: string }[] = [];
  page.on('request', (request) => requests.push({ method: request.method(), url: request.url() }));

  await openDemo(page);
  const box = page.locator('#box');
  await box.getByRole('menubar').getByText('File', { exact: true }).click();
  await expect(box.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box.getByRole('menu')).toHaveCount(0);
  await box.locator('.react-flow__node[data-id="orders"]').dblclick();
  await expect(box.locator('.react-flow__node[data-id="events"]')).toBeVisible();
  // The dive is still settling for a moment: a click on Root before then is lost, so click until it takes.
  await expect(async () => {
    await box.getByTestId('breadcrumb').getByRole('button', { name: 'Root' }).click();
    await expect(box.getByTestId('breadcrumb')).not.toContainText('Orders', { timeout: 1000 });
  }).toPass();
  await expect(box.locator('.react-flow__node[data-id="web"]')).toBeVisible();
  await page.keyboard.press('Meta+k');
  const palette = box.getByPlaceholder(/Type a command or search/);
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await box.locator('.react-flow__node').first().click();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

  const strays = requests.filter(({ method, url }) => {
    if (url.startsWith('data:') || url.startsWith('blob:')) return false;
    if (method !== 'GET' || !url.startsWith(`${ORIGIN}/`)) return true;
    return !allowed.has(new URL(url).pathname);
  });
  expect(requests.length).toBeGreaterThan(3);
  expect(strays).toEqual([]);

  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});
