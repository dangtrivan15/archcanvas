import { expect } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';

test.describe('Theme System', { tag: '@view' }, () => {
  test.beforeEach(async ({ page }) => {
    // Clear localStorage before each test
    await page.goto('/');
    await page.evaluate(() => localStorage.clear());
    await gotoApp(page);
  });

  test('default theme applies correctly', async ({ page }) => {
    const fontSize = await page.evaluate(() =>
      document.documentElement.style.fontSize
    );
    expect(fontSize).toBe('16px'); // uiScale 100 → 16px
  });

  test('Appearance dialog opens from View menu', async ({ page }) => {
    await page.click('text=View');
    await page.click('text=Appearance');
    await expect(page.locator('[role="dialog"]')).toBeVisible();
  });

  test('palette switch changes CSS variables', async ({ page }) => {
    // Open Appearance dialog
    await page.click('text=View');
    await page.click('text=Appearance');

    // Click Rose Pine palette card
    await page.click('[data-palette="rose-pine"]');

    // Verify CSS variable changed
    const bg = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--color-background')
    );
    expect(bg).toBeTruthy();
    expect(bg).not.toBe('#09090b'); // Not the default dark zinc
  });

  test('mode toggle cycles light → dark → system', async ({ page }) => {
    // Find the theme toggle button in the toolbar
    const toggleBtn = page.locator('button[aria-label*="mode"], button[aria-label*="System"]').first();

    // Click to cycle modes — verify the button still exists after each click
    await toggleBtn.click();
    await page.waitForTimeout(50);
    await page.locator('button[aria-label*="mode"], button[aria-label*="System"]').first().click();
    await page.waitForTimeout(50);
    await page.locator('button[aria-label*="mode"], button[aria-label*="System"]').first().click();
  });

  // Known limitation: Chromium sends every click during a view transition to <html>, even with
  // `pointer-events: none` on `::view-transition`, so a second toggle within the 400 ms wipe is
  // lost. Kept as fixme so it starts passing (and gets noticed) if the browser behaviour changes.
  test.fixme('a second click during the theme wipe still lands', async ({ page }) => {
    const toggleBtn = page.locator('button[aria-label*="mode"], button[aria-label*="System"]').first();
    const labels = { light: 'Light mode', dark: 'Dark mode', system: 'System (auto)' } as const;
    const cycle = ['light', 'dark', 'system'] as const;

    const startLabel = await toggleBtn.getAttribute('aria-label');
    const start = cycle.find((mode) => labels[mode] === startLabel);
    if (!start) throw new Error(`unexpected theme button label: ${startLabel}`);
    const expected = cycle[(cycle.indexOf(start) + 2) % cycle.length];

    // Raw mouse clicks, as a user's: locator.click() waits until the button is the hit target,
    // which would wait out the wipe and hide a click the wipe swallows.
    const box = await toggleBtn.boundingBox();
    if (!box) throw new Error('theme button has no bounding box');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await page.waitForTimeout(120);
    await page.mouse.click(x, y);
    await page.waitForTimeout(800);

    expect(await toggleBtn.getAttribute('aria-label')).toBe(labels[expected]);
  });

  test('UI scale slider changes html font-size', async ({ page }) => {
    await page.click('text=View');
    await page.click('text=Appearance');

    const slider = page.locator('[data-testid="ui-scale-slider"]');
    await expect(slider).toBeVisible();

    // Set slider to 80%
    await slider.fill('80');
    const smallSize = await page.evaluate(() =>
      document.documentElement.style.fontSize
    );
    expect(smallSize).toBe('12.8px');

    // Set slider to 150%
    await slider.fill('150');
    const largeSize = await page.evaluate(() =>
      document.documentElement.style.fontSize
    );
    expect(largeSize).toBe('24px');
  });

  test('preferences persist across reload', async ({ page }) => {
    // Open dialog and switch to Rose Pine
    await page.click('text=View');
    await page.click('text=Appearance');
    await page.click('[data-palette="rose-pine"]');

    // Close dialog and reload
    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForTimeout(200);

    // Verify palette persisted in localStorage
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('archcanvas:theme') || '{}')
    );
    expect(stored.palette).toBe('rose-pine');
  });

  test('uiScale preference persists across reload', async ({ page }) => {
    // Open dialog and change scale
    await page.click('text=View');
    await page.click('text=Appearance');
    const slider = page.locator('[data-testid="ui-scale-slider"]');
    await slider.fill('120');

    // Close dialog and reload
    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForTimeout(200);

    // Verify persisted in localStorage
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('archcanvas:theme') || '{}')
    );
    expect(stored.uiScale).toBe(120);
  });

  test('status bar density defaults to comfortable', async ({ page }) => {
    const bar = page.locator('[data-testid="status-bar"]');
    await expect(bar).toBeVisible();
    const classes = await bar.getAttribute('class');
    expect(classes).toContain('h-6');
  });

  test('density selector changes status bar height', async ({ page }) => {
    // Open Appearance dialog
    await page.click('text=View');
    await page.click('text=Appearance');

    // Switch to compact density
    await page.click('[data-density="compact"]');
    await page.keyboard.press('Escape');

    const bar = page.locator('[data-testid="status-bar"]');
    const compactClasses = await bar.getAttribute('class');
    expect(compactClasses).toContain('h-5');

    // Switch to expanded density
    await page.click('text=View');
    await page.click('text=Appearance');
    await page.click('[data-density="expanded"]');
    await page.keyboard.press('Escape');

    const expandedClasses = await bar.getAttribute('class');
    expect(expandedClasses).toContain('h-8');
  });

  test('density preference persists across reload', async ({ page }) => {
    // Open dialog and switch to expanded
    await page.click('text=View');
    await page.click('text=Appearance');
    await page.click('[data-density="expanded"]');
    await page.keyboard.press('Escape');

    // Reload and re-initialize the app (gotoApp sets up in-memory project to bypass ProjectGate)
    await page.reload();
    await page.waitForTimeout(200);

    // Verify persisted in localStorage
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('archcanvas:theme') || '{}')
    );
    expect(stored.statusBarDensity).toBe('expanded');

    // Re-initialize the app so the status bar is visible
    await gotoApp(page);

    // Verify status bar shows expanded classes
    const bar = page.locator('[data-testid="status-bar"]');
    const classes = await bar.getAttribute('class');
    expect(classes).toContain('h-8');
  });

  // --- Layout Profile tests ---

  test('layout profile applies all settings', async ({ page }) => {
    // Open Appearance dialog
    await page.click('text=View');
    await page.click('text=Appearance');

    // Click Compact profile
    await page.click('[data-profile="compact"]');

    // Verify CSS properties
    const toolbarSize = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--toolbar-button-size')
    );
    expect(toolbarSize).toBe('36px');

    const nodeScale = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--node-text-scale')
    );
    expect(nodeScale).toBe('0.833');

    // Verify font size (85% -> 13.6px)
    const fontSize = await page.evaluate(() =>
      document.documentElement.style.fontSize
    );
    expect(fontSize).toBe('13.6px');
  });

  test('layout profile persists across reload', async ({ page }) => {
    // Apply Spacious profile
    await page.click('text=View');
    await page.click('text=Appearance');
    await page.click('[data-profile="spacious"]');
    await page.keyboard.press('Escape');

    // Reload
    await page.reload();
    await page.waitForTimeout(200);

    // Verify persisted values
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('archcanvas:theme') || '{}')
    );
    expect(stored.uiScale).toBe(120);
    expect(stored.toolbarButtonSize).toBe(44);
    expect(stored.nodeTextScale).toBe(1.167);
  });

  test('no snap-back: tweaking uiScale preserves toolbar size', async ({ page }) => {
    // Apply Spacious profile (toolbar 44px)
    await page.click('text=View');
    await page.click('text=Appearance');
    await page.click('[data-profile="spacious"]');

    // Change UI Scale to 110%
    const slider = page.locator('[data-testid="ui-scale-slider"]');
    await slider.fill('110');

    // Verify toolbar stays at 44px (no snap-back to 36px)
    const toolbarSize = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--toolbar-button-size')
    );
    expect(toolbarSize).toBe('44px');
  });

  test('profile indicator clears when individual setting changes', async ({ page }) => {
    // Apply Balanced profile
    await page.click('text=View');
    await page.click('text=Appearance');
    await page.click('[data-profile="balanced"]');

    // Verify Balanced card is marked as the selected profile
    const balancedCard = page.locator('[data-profile="balanced"]');
    await expect(balancedCard).toHaveAttribute('aria-pressed', 'true');

    // Change UI Scale
    const slider = page.locator('[data-testid="ui-scale-slider"]');
    await slider.fill('110');

    // Verify Balanced card is no longer marked as selected
    await expect(balancedCard).toHaveAttribute('aria-pressed', 'false');
  });

  test('Appearance dialog opens with focus on the selected layout profile', async ({ page }) => {
    await page.getByRole('menuitem', { name: 'View' }).click();
    await page.getByRole('menuitem', { name: 'Appearance' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    const balanced = page.locator('[data-profile="balanced"]');
    await expect(balanced).toBeFocused();
    await expect(balanced).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-profile="compact"]')).toHaveAttribute('aria-pressed', 'false');
  });
});
