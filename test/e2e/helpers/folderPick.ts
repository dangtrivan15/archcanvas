import { expect, type Page } from '@playwright/test';

/** Linux WebKit is not Safari; the checks that need Apple's engine skip there and run on macOS. */
export const webkitOffMac = (browserName: string) => browserName === 'webkit' && process.platform !== 'darwin';
export const NEEDS_APPLE_WEBKIT =
  'Linux WebKit differs from Safari here (no private storage, different font and SVG-image rendering); runs on macOS';

/** Picks `folder` as a person does: `click` opens the browser's chooser, which gets the folder. */
export async function pickFolder(page: Page, folder: string, click: () => Promise<void>) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click()]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(folder);
}
