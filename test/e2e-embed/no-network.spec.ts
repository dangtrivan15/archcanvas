import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { openDemo, settledTransform } from './helpers';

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

interface Request {
  method: string;
  url: string;
}

/** Every request the page's context makes from now on, and every websocket the page opens. */
function record(page: Page): { requests: Request[]; sockets: string[] } {
  const requests: Request[] = [];
  // The context sees what the page's own request event misses, such as a service worker script fetched by `register`.
  page.context().on('request', (request) => requests.push({ method: request.method(), url: request.url() }));
  const sockets: string[] = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  return { requests, sockets };
}

/** The requests that are neither a `data:` or `blob:` URL nor a GET for a file the demo build emitted. */
function strays(requests: Request[]): Request[] {
  const allowed = new Set(emitted(path.resolve('dist-demo')));
  allowed.add('/');
  return requests.filter(({ method, url }) => {
    if (url.startsWith('data:') || url.startsWith('blob:')) return false;
    if (method !== 'GET' || !url.startsWith(`${ORIGIN}/`)) return true;
    return !allowed.has(new URL(url).pathname);
  });
}

test('browsing the box requests only the bundle\'s own files, and registers no service worker', async ({ page }) => {
  const { requests, sockets } = record(page);

  await openDemo(page);
  const box = page.locator('#box');
  await box.getByRole('menubar').getByText('File', { exact: true }).click();
  await expect(box.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box.getByRole('menu')).toHaveCount(0);
  await box.locator('.react-flow__node[data-id="orders"]').dblclick();
  await expect(box.locator('.react-flow__node[data-id="events"]')).toBeVisible();
  // The canvas ignores navigation while the dive tweens, so wait for it before leaving.
  await settledTransform(page);
  await box.getByTestId('breadcrumb').getByRole('button', { name: 'Root' }).click();
  await expect(box.getByTestId('breadcrumb')).not.toContainText('Orders');
  await expect(box.locator('.react-flow__node[data-id="web"]')).toBeVisible();
  // The box refocuses itself two frames after the Root button turns to text; a slow runner can press before that.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const host = document.querySelector('#box > div');
        return document.activeElement === host && !!host?.shadowRoot?.activeElement?.closest('.ac-root');
      }),
    )
    .toBe(true);
  await page.keyboard.press('Meta+k');
  const palette = box.getByPlaceholder(/Type a command or search/);
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await box.locator('.react-flow__node').first().click();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));

  expect(requests.length).toBeGreaterThan(3);
  expect(strays(requests)).toEqual([]);
  expect(sockets).toEqual([]);

  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});

test('exporting an SVG from the box embeds the bundle\'s own font files, never the host page\'s /fonts/', async ({ page }) => {
  const { requests, sockets } = record(page);
  await openDemo(page);
  // No native save dialog in a test: the saver falls back to a download.
  await page.evaluate(() => {
    Object.assign(window, {
      showSaveFilePicker: async () => {
        throw new Error('E2E test: no native file picker');
      },
    });
  });

  const box = page.locator('#box');
  await box.getByRole('menubar').getByText('File', { exact: true }).click();
  await box.getByRole('menuitem', { name: /Export…/ }).click();
  const dialog = box.getByRole('dialog');
  await expect(dialog).toContainText('Export Canvas');
  await expect(dialog.getByRole('button', { name: 'SVG' })).toHaveAttribute('aria-pressed', 'true');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('Demo_Shop.svg');
  await expect(dialog).toHaveCount(0);

  // The exported file carries the box's three faces as data: sources, in the box's two families.
  const svg = readFileSync((await saved.path())!, 'utf8');
  expect(svg.match(/@font-face/g)).toHaveLength(3);
  expect(svg).toContain('ArchCanvas Inter');
  expect(svg).toContain('ArchCanvas Monaspace Argon');
  expect(svg.match(/url\('data:font\/woff2;base64,/g)).toHaveLength(3);

  const paths = requests.filter(({ url }) => url.startsWith(`${ORIGIN}/`)).map(({ url }) => new URL(url).pathname);
  expect(paths.filter((p) => p.includes('/fonts/') && !p.startsWith('/assets/'))).toEqual([]);
  expect(strays(requests)).toEqual([]);
  expect(sockets).toEqual([]);
});
