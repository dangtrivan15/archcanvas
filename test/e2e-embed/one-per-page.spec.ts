import { expect, test } from '@playwright/test';
import { events, openDemo } from './helpers';

const MESSAGE = 'Only one ArchCanvas per page in this version';

test('a second box shows the one-per-page message and sends one fatal error; the first keeps working and the claim', async ({ page }) => {
  await openDemo(page);
  const toggle = page.locator('#toggle-second');
  await toggle.click();
  const second = page.locator('#box-2');
  await expect(second.getByText(MESSAGE)).toBeVisible();
  const refused = (await events(page)).filter((event) => event.type === 'error' && event.code === 'one-per-page');
  expect(refused).toEqual([expect.objectContaining({ type: 'error', code: 'one-per-page', fatal: true })]);

  // The first box still acts: reveal answers, and the menubar opens a menu.
  expect(await page.evaluate(() => window.__demo!.reveal('main:db'))).toBe(true);
  await page.locator('#box').getByRole('menuitem', { name: 'File' }).click().catch(async () => {
    await page.locator('#box').getByRole('menubar').getByText('File', { exact: true }).click();
  });
  await expect(page.locator('#box').getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');

  // Off and on again: the first still holds the claim, so the message comes back.
  await toggle.click();
  await expect(second.getByText(MESSAGE)).toHaveCount(0);
  await toggle.click();
  await expect(second.getByText(MESSAGE)).toBeVisible();
  const again = (await events(page)).filter((event) => event.type === 'error' && event.code === 'one-per-page');
  expect(again).toHaveLength(2);
});

declare global {
  interface Window {
    __demo?: import('../../demo/main').Demo;
  }
}
