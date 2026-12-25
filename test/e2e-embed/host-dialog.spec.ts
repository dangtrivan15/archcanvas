import { expect, test, type Page } from '@playwright/test';
import { canvas, clickEmptyCanvas, focusInBox, openDemo } from './helpers';

/**
 * A host modal around the box (spec :34), on `?in-modal=1`. The modal closes on Escape through a listener on
 * `document` in the capture phase, as a host's own Radix dialog does, so it hears a key before anything in the box can
 * stop it. An Escape typed in the box is the box's alone and leaves the modal open; one typed in the host's own field
 * still closes it.
 *
 * On `?in-modal=native` the box sits in a host `<dialog>` opened with `showModal()`. No listener closes that one: the
 * browser does, as Escape's default action, unless the key is prevented. An Escape typed in the box leaves it open too.
 */

const box = (page: Page) => page.locator('#box');
const hostModal = (page: Page) => page.locator('#host-modal');
const hostModalOpen = (page: Page) => page.evaluate(() => window.__demo!.hostModalOpen());
const hostNativeDialogOpen = (page: Page) => page.evaluate(() => window.__demo!.hostNativeDialogOpen());
/** The box's palette's search field. */
const paletteInput = (page: Page) => box(page).getByPlaceholder(/Type a command or search/);
/** Gives a close the Escape set off time to be drawn. */
const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));

/** Opens the demo with the box inside the host's modal, and checks the modal is open around it. */
async function openInModal(page: Page): Promise<void> {
  await openDemo(page, 'in-modal=1');
  expect(await hostModalOpen(page)).toBe(true);
  await expect(hostModal(page)).toHaveAttribute('role', 'dialog');
  await expect(hostModal(page).locator('#box')).toHaveCount(1);
}

/** Opens the demo with the box inside the host's `<dialog>`, opened with `showModal()`, and checks it is open around it. */
async function openInNativeDialog(page: Page): Promise<void> {
  await openDemo(page, 'in-modal=native');
  expect(await hostNativeDialogOpen(page)).toBe(true);
  await expect(page.locator('#host-native-dialog #box')).toHaveCount(1);
}

test("(a) Escape with the box's palette open closes only the palette", async ({ page }) => {
  await openInModal(page);
  await clickEmptyCanvas(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(paletteInput(page)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(paletteInput(page)).toHaveCount(0);
  await settle(page);
  expect(await hostModalOpen(page)).toBe(true);
  await expect(canvas(page)).toBeVisible();
});

test("(b) Escape with focus on the box's canvas leaves the host modal open", async ({ page }) => {
  await openInModal(page);
  await clickEmptyCanvas(page);
  expect(await focusInBox(page)).not.toBeNull();

  await page.keyboard.press('Escape');
  await settle(page);
  expect(await hostModalOpen(page)).toBe(true);
  await expect(canvas(page)).toBeVisible();
});

test("(c) Escape in the palette's input closes the palette and leaves the host modal open", async ({ page }) => {
  await openInModal(page);
  await clickEmptyCanvas(page);
  await page.keyboard.press('ControlOrMeta+k');
  const input = paletteInput(page);
  await expect(input).toBeFocused();
  await page.keyboard.type('zz');
  await expect(input).toHaveValue('zz');

  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await settle(page);
  expect(await hostModalOpen(page)).toBe(true);
  await expect(canvas(page)).toBeVisible();
});

test("(d) Escape in the host's field closes the host modal", async ({ page }) => {
  await openInModal(page);
  const field = page.locator('#host-modal-field');
  await field.click();
  await expect(field).toBeFocused();

  await page.keyboard.press('Escape');
  await expect.poll(() => hostModalOpen(page)).toBe(false);
  await expect(hostModal(page)).toHaveCount(0);
});

test("(e) Escape with focus on the box's canvas leaves a native host dialog open", async ({ page }) => {
  await openInNativeDialog(page);
  await clickEmptyCanvas(page);
  expect(await focusInBox(page)).not.toBeNull();

  await page.keyboard.press('Escape');
  await settle(page);
  expect(await hostNativeDialogOpen(page)).toBe(true);
  await expect(canvas(page)).toBeVisible();
});

test("(f) Escape in a host field inside the native host dialog closes it", async ({ page }) => {
  await openInNativeDialog(page);
  const field = page.locator('#host-native-dialog-field');
  await field.click();
  await expect(field).toBeFocused();

  await page.keyboard.press('Escape');
  await expect.poll(() => hostNativeDialogOpen(page)).toBe(false);
});
