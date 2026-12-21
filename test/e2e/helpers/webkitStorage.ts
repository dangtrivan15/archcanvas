import type { BrowserContext } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test as base } from './offlineRegistry';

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
/** The storage outlives the profile, so a test starts from, and leaves, an empty one. */
async function emptyPrivateStorage(context: BrowserContext, baseURL: string | undefined) {
  const page = await context.newPage();
  await page.goto(baseURL ?? '/');
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) {
      await root.removeEntry(name, { recursive: true });
    }
  });
  await page.close();
}

export const test = base.extend({
  context: async (
    { context, browserName, playwright, launchOptions, headless, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL, serviceWorkers },
    use,
  ) => {
    if (browserName !== 'webkit') {
      await use(context);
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
    await emptyPrivateStorage(persistent, baseURL);
    await use(persistent);
    await emptyPrivateStorage(persistent, baseURL);
    await persistent.close();
    await rm(profile, { recursive: true, force: true });
  },
});
