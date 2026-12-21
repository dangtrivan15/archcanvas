import { expect } from '@playwright/test';
import { test } from './helpers/offlineRegistry';

// The default headless shell never evaluates installability (it reports no
// errors even with the manifest missing), so this file runs in full Chromium.
test.use({ channel: 'chromium' });
test.skip(({ browserName }) => browserName !== 'chromium', 'Chrome-only: installability is read over the Chrome DevTools protocol');

test.describe('web app install', () => {
  test('the page links a web app manifest', async ({ page, request }) => {
    await page.goto('/');
    const href = await page.locator('link[rel=manifest]').getAttribute('href');
    expect(href).toBe('/manifest.webmanifest');

    const res = await request.get('/manifest.webmanifest');
    expect(res.ok()).toBe(true);
    const manifest = await res.json();
    expect(manifest.name).toBe('ArchCanvas');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');

    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    for (const icon of manifest.icons) {
      const iconRes = await request.get(icon.src);
      expect(iconRes.status()).toBe(200);
      expect(iconRes.headers()['content-type']).toContain('image/png');
    }
  });

  test('Chrome reports no installability errors', async ({ page }) => {
    await page.goto('/');
    const cdp = await page.context().newCDPSession(page);
    const result = await cdp.send('Page.getInstallabilityErrors');
    // Playwright contexts are incognito-like, which Chrome always reports;
    // every other error is about the manifest, icons or origin.
    const errors = result.installabilityErrors.filter((e) => e.errorId !== 'in-incognito');
    expect(errors).toEqual([]);
  });
});
