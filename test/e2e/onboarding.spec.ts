import { expect } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { gotoApp, gotoEmptyProject } from './e2e-helpers';

test.describe('onboarding wizard', () => {
  test('wizard appears for empty project', async ({ page }) => {
    await gotoEmptyProject(page);

    // Wizard visible — both init-method options should be present
    await expect(page.getByText('Set up with your agent')).toBeVisible();
    await expect(page.getByText('Blank Canvas')).toBeVisible();

    // Canvas NOT visible
    await expect(page.locator('.react-flow')).not.toBeVisible();
  });

  test('blank canvas button is clickable', async ({ page }) => {
    await gotoEmptyProject(page);

    // Verify the Blank Canvas button exists and is clickable.
    // The full completion flow is tested by unit tests — E2E just
    // verifies the wizard UI renders and buttons are interactive.
    const blankBtn = page.getByText('Blank Canvas');
    await expect(blankBtn).toBeVisible();
    await expect(blankBtn).toBeEnabled();
    await blankBtn.click();
    // No crash — the stub fs will cause completeOnboarding to write
    // files that disappear (exists() always returns false), so the
    // wizard may reappear, but no errors should occur.
  });

  test('Set up with your agent shows the prompt and opens the canvas', async ({ page }) => {
    await gotoEmptyProject(page);

    // The default stub fs forgets writes; swap in one that remembers them so
    // "Open canvas" can write main.yaml and load it back.
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (window as any).__archcanvas_fileStore__;
      const files = new Map<string, string>();
      store.setState({
        fs: {
          getName: () => 'test-project',
          getPath: () => null,
          readFile: async (p: string) => {
            const v = files.get(p);
            if (v === undefined) throw new Error(`ENOENT: ${p}`);
            return v;
          },
          writeFile: async (p: string, c: string) => { files.set(p, c); },
          exists: async (p: string) => files.has(p),
          mkdir: async () => {},
          listFiles: async () => [],
        },
      });
    });

    await page.getByText('Set up with your agent').click();
    await expect(page.getByRole('textbox')).toContainText('ArchCanvas format guide');
    await expect(page.getByRole('button', { name: 'Open canvas' })).toBeInViewport();

    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('button', { name: /Set up with your agent/ })).toBeVisible();
    await expect(page.getByText('Blank Canvas')).toBeVisible();
    await expect(page.getByText('Start from Template')).toBeVisible();

    await page.getByRole('button', { name: /Set up with your agent/ }).click();
    await page.getByRole('button', { name: 'Open canvas' }).click();
    await expect(page.getByTestId('main-canvas')).toBeVisible();
  });

  test('escape hatch returns to the project gate without loading a project', async ({ page }) => {
    await gotoEmptyProject(page);

    // Wizard is up.
    await expect(page.getByText('Welcome to ArchCanvas')).toBeVisible();

    // Bail out via the "open a different project" escape link.
    await page.getByTestId('onboarding-exit').click();

    // Back at the ProjectGate: wizard gone, gate's Open button present.
    await expect(page.getByText('Welcome to ArchCanvas')).not.toBeVisible();
    await expect(page.getByRole('button', { name: /Open/ })).toBeVisible();
    await expect(page.locator('.react-flow')).not.toBeVisible();
  });

  test('existing project skips wizard', async ({ page }) => {
    await gotoApp(page);

    // Canvas visible, wizard NOT
    await expect(page.locator('.react-flow')).toBeVisible();
    // The wizard welcome text should not be present
    await expect(page.getByText('Welcome to ArchCanvas')).not.toBeVisible();
  });
});
