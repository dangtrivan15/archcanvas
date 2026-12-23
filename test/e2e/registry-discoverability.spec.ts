import { expect, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp } from './e2e-helpers';

test.describe('registry discoverability', () => {
  test.beforeEach(async ({ page }) => {
    // Register wildcard FIRST — Playwright uses LIFO, so this is checked last.
    await page.route('https://registry.archcanvas.dev/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], total: 0, namespaces: [], tags: [], updates: [] }),
      });
    });
    // Register specific stats route SECOND — checked first by Playwright (LIFO).
    await page.route('https://registry.archcanvas.dev/api/v1/stats', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ totalNodeDefs: 150, totalNamespaces: 12, totalDownloads: 5000 }),
      });
    });
    await gotoApp(page);
  });

  test('Registry menu is visible in TopMenubar', async ({ page }) => {
    await expect(page.getByRole('menubar').getByText('Registry')).toBeVisible();
  });

  test('Left Toolbar has registry button with correct aria-label', async ({ page }) => {
    await expect(page.getByRole('button', { name: /Open Registry/ })).toBeVisible();
  });

  test('Status Bar registry indicator is present', async ({ page }) => {
    await expect(page.getByTestId('registry-indicator')).toBeVisible();
  });

  test('clicking Browse Community Registry opens registry panel', async ({ page }) => {
    // First open the panel via toolbar so it's mounted (smart default = community with no installs)
    await page.getByRole('button', { name: /Open Registry/ }).first().click();
    // Switch to installed tab manually to prove the panel is not already on community
    await page.getByTestId('tab-installed').click();
    await expect(page.getByTestId('tab-installed')).toHaveAttribute('aria-selected', 'true');
    // Now click "Browse Community Registry" from the menu
    await page.getByRole('menubar').getByText('Registry').click();
    await page.getByRole('menuitem', { name: 'Browse Community Registry' }).click();
    // The community tab should now be active
    await expect(page.getByTestId('tab-community')).toHaveAttribute('aria-selected', 'true');
  });

  test('clicking Left Toolbar registry button opens registry panel', async ({ page }) => {
    await page.getByRole('button', { name: /Open Registry/ }).first().click();
    // Smart default with no installs = community tab
    await expect(page.getByTestId('tab-community')).toHaveAttribute('aria-selected', 'true');
  });

  test('Check for Updates opens the registry dialog and says what it found', async ({ page }) => {
    await page.getByRole('menubar').getByText('Registry').click();
    await page.getByRole('menuitem', { name: 'Check for Updates' }).click();
    const dialog = page.getByRole('dialog', { name: 'Node Type Registry' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByText('No community node types are installed, so there is nothing to update.'),
    ).toBeVisible();
  });

  test('Check for Updates says the registry could not be reached when the check fails, though the last ping said online', async ({ page }) => {
    await page.route(CHECK_UPDATES_URL, (route) => route.abort('internetdisconnected'));
    await seedOneInstalledType(page, 'online');
    const dialog = await clickCheckForUpdates(page);
    await expect(dialog.getByRole('status')).toHaveText(
      "Couldn't reach the community registry, so updates weren't checked.",
    );
  });

  test('Check for Updates reports what it found though the last ping said offline', async ({ page }) => {
    await page.route(CHECK_UPDATES_URL, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ updates: [{ namespace: 'acme', name: 'widget', latestVersion: '2.0.0' }] }),
      }),
    );
    await seedOneInstalledType(page, 'offline');
    const dialog = await clickCheckForUpdates(page);
    await expect(dialog.getByRole('status')).toHaveText('1 update available.');
  });

  test('Check for Updates says it is checking while the check runs', async ({ page }) => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(CHECK_UPDATES_URL, async (route) => {
      await answered;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ updates: [] }) });
    });
    await seedOneInstalledType(page, 'online');
    const dialog = await clickCheckForUpdates(page);
    await expect(dialog.getByRole('status')).toHaveText('Checking for updates…');
    answer();
    await expect(dialog.getByRole('status')).toHaveText('No updates found for your 1 community node type.');
  });

  test('closing the Check for Updates dialog takes its message with it', async ({ page }) => {
    const message = 'No community node types are installed, so there is nothing to update.';
    const dialog = await clickCheckForUpdates(page);
    await expect(dialog.getByText(message)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: /Open Registry/ }).first().click();
    await page.getByTestId('tab-installed').click();
    await expect(page.getByText(/\d+ built-in/).first()).toBeVisible();
    // A snapshot, not a retrying assertion: the banner would clear itself after 4 s anyway.
    expect(await page.getByText(message).count()).toBe(0);
  });
});

const CHECK_UPDATES_URL = 'https://registry.archcanvas.dev/api/v1/nodedefs/check-updates';

/** Registry › Check for Updates, the way the user picks it; returns the dialog it opens. */
async function clickCheckForUpdates(page: Page) {
  await page.getByRole('menubar').getByText('Registry').click();
  await page.getByRole('menuitem', { name: 'Check for Updates' }).click();
  const dialog = page.getByRole('dialog', { name: 'Node Type Registry' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * One community node type counts as installed, and the last registry ping reads `remoteStatus`.
 * Waits for startup to settle first, so the startup ping can't overwrite the seeded status.
 */
async function seedOneInstalledType(page: Page, remoteStatus: 'online' | 'offline') {
  await page.waitForFunction(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    return w.__archcanvas_registryStore__?.getState().status === 'ready' && w.__archcanvas_registryStatus__?.getState().remoteStatus === 'online';
  });
  await page.evaluate((status) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__archcanvas_registryStore__.setState({ remoteInstalledVersions: new Map([['acme/widget', '1.0.0']]) });
    w.__archcanvas_registryStatus__.setState({ remoteStatus: status });
  }, remoteStatus);
}
