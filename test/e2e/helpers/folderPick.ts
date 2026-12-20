import { expect, type Page } from '@playwright/test';

// The engine leaves every name that starts with a dot out of a folder pick, so a project's
// `.archcanvas/` never reaches the page.
export const DOT_FOLDERS_LEFT_OUT =
  'WebKit drops dot-folders from folder picks (seen on a real iPad, 2026-12-20); runs once the project folder has no leading dot';

/** Picks `folder` as a person does: `click` opens the browser's chooser, which gets the folder. */
export async function pickFolder(page: Page, folder: string, click: () => Promise<void>) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click()]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(folder);
}
