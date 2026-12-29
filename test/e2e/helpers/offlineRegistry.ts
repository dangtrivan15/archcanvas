import { test as base, type Page } from '@playwright/test';

export const REGISTRY_HOST = /^https:\/\/registry\.archcanvas\.dev\//;
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-expose-headers': '*',
};

/**
 * Answers the community registry for `page` locally: browse and search get an empty list; anything
 * else fails like a request made offline, which the app handles silently.
 */
export async function routeOfflineRegistry(page: Page): Promise<void> {
  await page.route(REGISTRY_HOST, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/v1/nodedefs') {
      await route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], total: 0 }),
      });
      return;
    }
    await route.abort();
  });
}

/**
 * `test` with the community registry answered locally (`routeOfflineRegistry`) in every spec, e2e
 * and visual alike. A spec that needs the registry routes it itself (a later route wins).
 *
 * Left to the network, official sync downloads every official type from production on each
 * project open, which inflates the live download counts, and its answer lands at a random moment
 * and replaces the node registry, re-mapping every node mid-test.
 */
export const test = base.extend<{ offlineRegistry: void }>({
  offlineRegistry: [
    async ({ page }, use) => {
      await routeOfflineRegistry(page);
      await use();
    },
    { auto: true },
  ],
});
