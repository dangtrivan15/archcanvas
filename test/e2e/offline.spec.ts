import { expect, type BrowserContext, type Page, type Request } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from './helpers/offlineRegistry';
import { node } from './helpers/zoneProject';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(REPO_ROOT, 'dist');
const START_SCREEN = 'Open a project folder to get started.';

// The kill switch the recap documents: deployed as /sw.js, it clears the caches and unregisters.
const KILL_SWITCH = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
  })());
});
`;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

// nginx sends index.html with a Last-Modified and no Cache-Control, which lets a browser reuse it
// from its HTTP cache by heuristic. A date long ago makes that reuse certain here.
const LONG_AGO = new Date('2020-01-01T00:00:00Z').toUTCString();

interface Site {
  url: string;
  /** The build being served: replacing it is a deploy. */
  root: string;
  /** Bodies served in place of a build's files, by path. */
  overrides: Map<string, string>;
  /** While true, every request is cut off unanswered, as when the network is gone. */
  down: boolean;
  /** Every request's path and query, in order. */
  hits: string[];
  close(): Promise<void>;
}

async function fileOrNull(file: string): Promise<Buffer | null> {
  const info = await stat(file).catch(() => null);
  return info?.isFile() ? readFile(file) : null;
}

/**
 * Serves a build the way nginx.conf does (its headers and its fallback to index.html) on an
 * origin of the test's own, so a test can deploy another build to an open tab.
 */
async function serveSite(root: string): Promise<Site> {
  const server = createServer(async (req, res) => {
    site.hits.push(req.url ?? '/');
    if (site.down) {
      req.socket.destroy();
      return;
    }
    const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://site').pathname);
    let served = pathname;
    let body: Buffer | string | null = site.overrides.get(pathname) ?? (await fileOrNull(join(site.root, pathname)));
    if (body === null) {
      if (pathname.startsWith('/assets/')) {
        res.writeHead(404).end();
        return;
      }
      served = '/index.html';
      body = await readFile(join(site.root, 'index.html'));
    }
    const headers: Record<string, string> = {
      'content-type': TYPES[extname(served)] ?? 'application/octet-stream',
      'last-modified': LONG_AGO,
    };
    if (served === '/sw.js' || served === '/precache-manifest.json') headers['cache-control'] = 'no-cache';
    if (served.startsWith('/assets/')) headers['cache-control'] = 'max-age=31536000, public, immutable';
    res.writeHead(200, headers).end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const site: Site = {
    url: `http://127.0.0.1:${port}`,
    root,
    overrides: new Map(),
    down: false,
    hits: [],
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
  return site;
}

/** A second production build, with its own build id, into `outDir`. */
function buildInto(outDir: string): Promise<void> {
  return new Promise((done, fail) => {
    const vite = join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    const child = spawn(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', fail);
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`vite build exited ${code}\n${stderr}`))));
  });
}

/** Fails the page's registry requests in the page itself, as the offline-registry fixture would. */
function keepRegistryOffline() {
  const networkFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://registry.archcanvas.dev/')) return Promise.reject(new TypeError('Load failed'));
    return networkFetch(input, init);
  };
}

const manifestOf = async (dist: string): Promise<{ build: string; savedAt: string; files: string[] }> =>
  JSON.parse(await readFile(join(dist, 'precache-manifest.json'), 'utf-8'));

const workerReady = (page: Page) => page.evaluate(async () => void (await navigator.serviceWorker.ready));
const controlled = (page: Page) => page.evaluate(() => navigator.serviceWorker.controller !== null);
const pageBuild = (page: Page) => page.locator('meta[name="archcanvas-build"]').getAttribute('content');
const signals = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __archcanvas_serviceWorker__: () => unknown }).__archcanvas_serviceWorker__(),
  );
/** Set on the page's window: still there means the page was never reloaded. */
const markTab = (page: Page) => page.evaluate(() => ((window as unknown as { __openTab: boolean }).__openTab = true));
const tabMarked = (page: Page) =>
  page.evaluate(() => (window as unknown as { __openTab?: boolean }).__openTab === true);

// Playwright's WebKit can't route any request of a page a service worker controls: the
// offline-registry fixture is bypassed and the app's registry calls reach production. Nor can it
// emulate offline there: the page load fails before the worker sees it. So on WebKit the page
// fails its own registry calls, the network is taken away at the server, and the two tests that
// need Playwright's routing or offline mode are skipped (iPad Safari is covered by the device check).
const WEBKIT_NO_ROUTES = "Playwright's WebKit can't route or take offline a page a service worker controls";

// This spec is about the worker: it runs even under a project that blocks service workers.
test.use({ serviceWorkers: 'allow' });

let site: Site;
test.beforeEach(async ({ page, browserName }) => {
  site = await serveSite(DIST);
  if (browserName === 'webkit') await page.addInitScript(keepRegistryOffline);
});
test.afterEach(async () => {
  await site.close();
});

test.describe('the website offline @view', () => {
  test('starts offline', async ({ page, context, browserName }) => {
    test.skip(browserName === 'webkit', WEBKIT_NO_ROUTES);
    await page.goto(site.url);
    await workerReady(page);
    const asked = site.hits.length;

    await context.setOffline(true);
    await page.reload();

    await expect(page.getByText(START_SCREEN)).toBeVisible();
    const { savedAt } = await manifestOf(DIST);
    expect(await signals(page)).toEqual({ startedFromCache: { savedAt }, updateWaiting: false });
    // Everything came from the worker's cache: nothing reached the server.
    expect(site.hits.slice(asked)).toEqual([]);
  });

  test('starts when the server is unreachable', async ({ page }) => {
    await page.goto(site.url);
    await workerReady(page);
    const asked = site.hits.length;

    site.down = true;
    await page.reload();

    await expect(page.getByText(START_SCREEN)).toBeVisible();
    const { savedAt } = await manifestOf(DIST);
    expect(await signals(page)).toEqual({ startedFromCache: { savedAt }, updateWaiting: false });
    // Only the page itself tried the network; the app's files came from the worker's cache.
    expect(new Set(site.hits.slice(asked))).toEqual(new Set(['/']));
  });

  test('online navigations hit the network', async ({ page }) => {
    await page.goto(site.url);
    await workerReady(page);
    const loads = (url: string) => site.hits.filter((hit) => hit === url).length;
    const before = loads('/');

    for (let i = 0; i < 3; i++) await page.reload();
    // Going back to a page the browser's HTTP cache holds: without a worker, Chromium answers these
    // from that cache by heuristic (Chrome turns a visit to the page already shown into a reload).
    for (let i = 0; i < 3; i++) {
      await page.goto(`${site.url}/?elsewhere`);
      await page.goto(site.url);
    }

    expect(await controlled(page), 'the worker handled these page loads').toBe(true);
    expect(loads('/') - before).toBe(6);
    expect(loads('/?elsewhere')).toBe(3);
    expect(await signals(page)).toEqual({ startedFromCache: null, updateWaiting: false });
  });

  test('never reloads an open tab', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });

    // A tab open while the worker first installs: left alone, and not taken over.
    await page.goto(site.url);
    await markTab(page);
    await workerReady(page);
    expect(await tabMarked(page)).toBe(true);
    expect(await controlled(page)).toBe(false);

    // A tab the worker controls, open while a new build deploys.
    await page.reload();
    expect(await controlled(page)).toBe(true);
    const buildA = (await manifestOf(DIST)).build;
    expect(await pageBuild(page)).toBe(buildA);
    await markTab(page);
    const navigationsBefore = navigations;

    const distB = testInfo.outputPath('dist-b');
    await buildInto(distB);
    const buildB = (await manifestOf(distB)).build;
    expect(buildB).not.toBe(buildA);
    site.root = distB;

    // Coming back to the tab looks for a new deploy.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(async () => ((await signals(page)) as { updateWaiting: boolean }).updateWaiting).toBe(true);
    expect(await tabMarked(page), 'the open tab was reloaded').toBe(true);
    expect(navigations - navigationsBefore).toBe(0);
    const waiting = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting !== null);
    expect(waiting, 'the new worker waits instead of taking over').toBe(true);

    // The next page load gets the new build from the network, which leaves nothing to wait for.
    await page.reload();
    expect(await pageBuild(page)).toBe(buildB);
    expect(await signals(page)).toEqual({ startedFromCache: null, updateWaiting: false });
  });

  test('no cross-origin request goes through the worker', async ({ page, context, browserName }) => {
    test.skip(browserName === 'webkit', WEBKIT_NO_ROUTES);
    const fromWorker: string[] = [];
    context.on('request', (request) => {
      if (request.serviceWorker()) fromWorker.push(request.url());
    });
    await page.goto(site.url);
    await workerReady(page);

    const routed: string[] = [];
    await page.route(/^https:\/\/registry\.archcanvas\.dev\//, (route) => {
      routed.push(route.request().url());
      return route.fallback();
    });
    const registry: Request[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).hostname === 'registry.archcanvas.dev') registry.push(request);
    });
    // The app asks the registry for its stats as it starts, this time under the worker.
    await page.reload();
    expect(await controlled(page)).toBe(true);
    await expect.poll(() => registry.length).toBeGreaterThan(0);
    // A request the route answers, so there is a response to inspect.
    const status = await page.evaluate(() =>
      fetch('https://registry.archcanvas.dev/api/v1/nodedefs').then((r) => r.status),
    );
    expect(status).toBe(200);

    // Each one reached the page's own routes, which a request the worker answered never does.
    expect(registry.map((r) => r.url()).filter((url) => !routed.includes(url))).toEqual([]);
    let responses = 0;
    for (const request of registry) {
      const response = await request.response();
      if (!response) continue;
      responses++;
      expect(response.fromServiceWorker(), request.url()).toBe(false);
    }
    expect(responses).toBeGreaterThan(0);
    // The worker's own requests are seen (its precache), and none of them left the site.
    expect(fromWorker.length).toBeGreaterThan(0);
    expect(fromWorker.filter((url) => !url.startsWith(`${site.url}/`))).toEqual([]);
  });

  test('kill switch', async ({ page }) => {
    await page.goto(site.url);
    await workerReady(page);
    await page.reload();
    expect(await controlled(page)).toBe(true);
    expect(await page.evaluate(() => caches.keys())).not.toEqual([]);

    site.overrides.set('/sw.js', KILL_SWITCH);
    await page.reload();

    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// The kit is an offline renderer: offline it says so quietly and marks what needs a connection.
// ---------------------------------------------------------------------------------------------

const COPY_FIXTURE = 'test/fixtures/copy-project';
const NEEDS_CONNECTION = 'Needs a connection';
const offlineNote = (page: Page) => page.getByTestId('offline-note');
const recentCopy = (page: Page) => page.getByRole('button', { name: /^Copy Project\s*view only · copied / });

/**
 * Copies the fixture project while online (a browser without folder access: the copy goes to the
 * site's private storage), leaves it open, and returns once the service worker controls the page.
 */
async function copyOnline(page: Page, mode: 'light' | 'dark'): Promise<void> {
  await page.goto(site.url);
  await workerReady(page);
  await page.evaluate((m) => localStorage.setItem('archcanvas:theme', JSON.stringify({ mode: m })), mode);
  await page.reload();
  expect(await controlled(page)).toBe(true);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Open a folder to view' }).click(),
  ]);
  await chooser.setFiles(COPY_FIXTURE);
  await expect(node(page, 'api')).toBeVisible();
  await expect(page.getByRole('button', { name: 'View only', exact: true })).toBeVisible();
}

/** Takes the connection away, reloads on the saved copy and reopens the copy from Recent. */
async function reopenOffline(page: Page, context: BrowserContext): Promise<void> {
  await context.setOffline(true);
  await page.reload();
  await recentCopy(page).click();
  await expect(node(page, 'db')).toBeVisible();
}

test.describe('offline notes and "Needs a connection" @view', () => {
  test.beforeEach(async ({ context, browserName }) => {
    test.skip(browserName === 'webkit', "Playwright's WebKit has no OPFS in its default contexts, and can't go offline under a worker");
    await context.addInitScript(() => {
      delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
    });
  });

  test('a copy opens offline: the note shows, online-only features say so, and no request leaves the page', async ({ page, context }) => {
    await copyOnline(page, 'light');
    // Online: no note, and the community browser works.
    await expect(offlineNote(page)).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Registry' }).click();
    await page.getByRole('menuitem', { name: 'Browse Community Registry' }).click();
    await expect(page.getByTestId('community-search-input')).toBeVisible();
    await expect(page.getByTestId('community-needs-connection')).toHaveCount(0);

    await context.setOffline(true);
    await page.reload();
    await expect(recentCopy(page)).toBeVisible();

    const leaving: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        if (url.origin !== site.url) leaving.push(request.url());
      }
    });
    page.on('requestfailed', (request) => leaving.push(`failed: ${request.url()}`));
    await recentCopy(page).click();
    await expect(node(page, 'db')).toBeVisible();
    await expect(offlineNote(page)).toHaveText(/^Offline — using ArchCanvas as saved on .+\.$/);
    expect(await offlineNote(page).evaluate((el) => el.querySelector('button, a'))).toBeNull();

    await page.getByRole('menuitem', { name: 'Registry' }).click();
    await page.getByRole('menuitem', { name: 'Browse Community Registry' }).click();
    await expect(page.getByTestId('community-needs-connection')).toHaveText(NEEDS_CONNECTION);
    await expect(page.getByTestId('community-search-input')).toHaveCount(0);
    expect(leaving).toEqual([]);

    // The connection returns: the browser is usable again, with no reload.
    await markTab(page);
    await context.setOffline(false);
    await expect(page.getByTestId('community-search-input')).toBeVisible();
    await expect(offlineNote(page)).toHaveCount(0);
    expect(await tabMarked(page)).toBe(true);
  });

  for (const mode of ['light', 'dark'] as const) {
    test(`the offline note has 4.5:1 contrast in ${mode} mode`, async ({ page, context }) => {
      await copyOnline(page, mode);
      await reopenOffline(page, context);
      await expect(offlineNote(page)).toBeVisible();
      const ratio = await offlineNote(page).evaluate((el) => {
        const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
        const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const lum = ([r, g, b]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        // The note has no background of its own: the first ancestor that paints one is behind it.
        let behind: Element | null = el;
        while (behind) {
          const [, , , alpha = 1] = parse(getComputedStyle(behind).backgroundColor);
          if (alpha > 0 && getComputedStyle(behind).backgroundColor !== 'rgba(0, 0, 0, 0)') break;
          behind = behind.parentElement;
        }
        const back = behind ? getComputedStyle(behind).backgroundColor : 'rgb(255, 255, 255)';
        const [a, b] = [lum(parse(getComputedStyle(el).color)), lum(parse(back))];
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      console.log(`offline note contrast (${mode}): ${ratio.toFixed(2)}`);
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      expect(await page.evaluate(() => document.documentElement.dataset.mode)).toBe(mode);
    });
  }
});
