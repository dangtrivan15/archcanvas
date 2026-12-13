import { expect } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';
import { openMemoryProject } from './helpers/memoryProject';

const MAIN = 'apiVersion: v1\nname: Offline\nnodes: []\nedges: []\n';

test('opening a project never sends a request to the community registry network', async ({ page }) => {
  const seen: Array<{ url: string; request: import('@playwright/test').Request }> = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname === 'registry.archcanvas.dev') {
      seen.push({ url: request.url(), request });
    }
  });

  await gotoApp(page);
  await openMemoryProject(page, { '.archcanvas/main.yaml': MAIN });

  // Official sync runs on open, so the registry is asked; the test is vacuous if it is not.
  await expect.poll(() => seen.length).toBeGreaterThan(0);
  await page.waitForTimeout(500);

  // A request answered by a route has no server behind it; one that went out has an address.
  for (const { url, request } of seen) {
    const response = await request.response();
    expect(response === null ? null : await response.serverAddr(), url).toBeNull();
  }
});
