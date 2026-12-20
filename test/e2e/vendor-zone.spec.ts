import { expect } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';

test('a vendor zone shows the cloud mark on its label', { tag: '@view' }, async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
  const main = [
    'apiVersion: v1',
    'project:',
    '  name: Vendor',
    'nodes:',
    '  - id: payments',
    '    type: zone/vendor',
    '    displayName: Stripe',
    '    position: { x: 0, y: 0 }',
    '',
  ].join('\n');
  await openMemoryProject(page, { '.archcanvas/main.yaml': main }, 'vendor');
  const icon = page
    .getByTestId('main-canvas')
    .locator('.react-flow__node[data-id="payments"] .zone-frame-label svg.lucide-cloud-cog');
  await expect(icon).toBeVisible();
});
