import { expect, type BrowserContext } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test as base } from './offlineRegistry';

/**
 * The storage outlives the profile, so a test starts from, and leaves, an empty one. Where the engine has
 * no private storage (Linux WebKit) there is nothing to empty.
 *
 * It is emptied from a blank page of the app's origin, answered here: the app never starts on it, so it makes
 * none of its start-up requests, which nothing would route yet.
 */
async function emptyPrivateStorage(context: BrowserContext, baseURL: string | undefined) {
  if (!baseURL) throw new Error('the private-storage fixture needs a baseURL');
  const blank = new URL('/__empty-private-storage__', baseURL);
  const page = await context.newPage();
  const elsewhere: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== blank.origin) elsewhere.push(request.url());
  });
  await page.route(blank.href, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Emptying private storage</title>' }),
  );
  try {
    await page.goto(blank.href);
    await page.evaluate(async () => {
      if (!navigator.storage?.getDirectory) return;
      try {
        const root = await navigator.storage.getDirectory();
        for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) {
          await root.removeEntry(name, { recursive: true });
        }
      } catch {
        // Rejected, as in a default WebKit context: no storage to empty.
      }
    });
  } finally {
    await page.close();
  }
  expect(elsewhere, 'the storage wipe page reached another origin').toEqual([]);
}

/**
 * `test` whose WebKit pages have private storage. Playwright's WebKit gives a page none in its default
 * contexts, which keep nothing on disk: `navigator.storage.getDirectory()` rejects with UnknownError. A
 * persistent context has it, as Safari outside Private Browsing does, so on WebKit each test runs in a new
 * one with the project's device settings.
 *
 * A separate profile folder does not separate the storage: every persistent WebKit context on a machine
 * shares one private-storage area, so two such tests running at once see each other's copies. The specs
 * that use this `test` run in the `webkit-*-copy` projects, one worker at a time (see the config).
 */
export const test = base.extend({
  context: async (
    { context, browserName, playwright, launchOptions, headless, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL, serviceWorkers },
    provide,
  ) => {
    if (browserName !== 'webkit') {
      await provide(context);
      return;
    }
    const profile = await mkdtemp(path.join(os.tmpdir(), 'archcanvas-webkit-'));
    const persistent = await playwright.webkit.launchPersistentContext(profile, {
      ...launchOptions,
      headless,
      viewport,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      baseURL,
      serviceWorkers,
    });
    try {
      await emptyPrivateStorage(persistent, baseURL);
      await provide(persistent);
      await emptyPrivateStorage(persistent, baseURL);
    } finally {
      await persistent.close();
      await rm(profile, { recursive: true, force: true });
    }
  },
});
