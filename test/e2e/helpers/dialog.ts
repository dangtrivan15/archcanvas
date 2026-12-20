import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Waits until a Radix dialog acts on Escape.
 *
 * Radix drops Escape until one re-render after the dialog mounts: its dismissable layer learns that
 * it is the topmost layer only then, so a dialog can be visible and focused while Escape is still
 * ignored. That re-render is the one that gives the layer (the element with the dialog role) its
 * inline `pointer-events: auto`. The key handler picks up the new render in a passive effect, which
 * has run by the next task.
 */
export async function waitUntilDialogTakesEscape(page: Page, dialog: Locator): Promise<void> {
  await expect.poll(() => dialog.evaluate((el) => (el as HTMLElement).style.pointerEvents)).toBe('auto');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
}
