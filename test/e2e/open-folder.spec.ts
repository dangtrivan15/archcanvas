import { expect, type BrowserContext, type Page } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import { openMemoryProject } from './helpers/memoryProject';

/**
 * Open… never fails without a word. Only a cancel in the folder picker is quiet. After a
 * release, a page opened earlier says the app was updated. With a project already open, the
 * picker shows in the tab that was clicked, and the chosen folder opens in a new tab.
 *
 * Playwright can't drive the browser's own folder picker, so `showDirectoryPicker` is replaced:
 * it records whether the page had a click to show a picker for, and answers with a folder in the
 * site's private storage (a real folder handle, which can be saved and handed to another tab).
 */

const HANDED_OVER = `apiVersion: archcanvas/v1
project: { name: Handed over }
nodes:
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
`;

/** The project the first tab has open (a project with no nodes would open onboarding). */
const FIRST = `apiVersion: archcanvas/v1
project: { name: First }
nodes:
  - { id: web, type: client/web-app, position: { x: 0, y: 0 } }
`;

type Answer = 'folder' | 'cancel' | 'refuse';

/** Replaces the picker in every tab of the context; `answer` says what it does. */
async function fakePicker(context: BrowserContext, answer: Answer) {
  await context.addInitScript((a: Answer) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    w.__pickerCalls = [];
    w.showDirectoryPicker = async () => {
      w.__pickerCalls.push({ clicked: navigator.userActivation.isActive });
      if (a === 'cancel') throw new DOMException('The user aborted a request.', 'AbortError');
      if (a === 'refuse') throw new DOMException('The request is not allowed in the current context.', 'NotAllowedError');
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('handoff');
    };
  }, answer);
}

/** A project folder in the site's private storage, for the fake picker to hand out. */
async function seedPrivateFolder(page: Page) {
  await page.evaluate(async (yaml) => {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('handoff', { create: true });
    const meta = await dir.getDirectoryHandle('archcanvas', { create: true });
    const file = await meta.getFileHandle('main.yaml', { create: true });
    const out = await file.createWritable();
    await out.write(yaml);
    await out.close();
  }, HANDED_OVER);
}

const pickerCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __pickerCalls: { clicked: boolean }[] }).__pickerCalls);

const projectName = (page: Page) =>
  page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const s = (window as any).__archcanvas_fileStore__?.getState();
    return s?.status === 'loaded' ? (s.project?.root.data.project?.name ?? null) : null;
  });

const handedOverKeys = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const req = indexedDB.open('archcanvas');
        req.onsuccess = () => {
          const db = req.result;
          const keys = db.transaction('handles', 'readonly').objectStore('handles').getAllKeys();
          keys.onsuccess = () => { db.close(); resolve((keys.result as string[]).filter((k) => k.startsWith('open:'))); };
          keys.onerror = () => reject(keys.error);
        };
        req.onerror = () => reject(req.error);
      }),
  );

const openButton = (page: Page) => page.getByRole('button', { name: /^Open/ }).first();

test.describe('Open… on the start screen', () => {
  for (const action of ['Open', 'Recent']) {
    test(`${action} waits for folder access before accepting another request`, async ({ page }) => {
      await page.goto('/');
      await seedPrivateFolder(page);
      await page.evaluate(async () => {
        localStorage.setItem('archcanvas:recentProjects', JSON.stringify([
          { name: 'Handed over', path: 'handoff', lastOpened: Date.now() },
        ]));
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('handoff');
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open('archcanvas', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('handles');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const tx = req.result.transaction('handles', 'readwrite');
            tx.objectStore('handles').put(dir, 'handoff');
            tx.oncomplete = () => { req.result.close(); resolve(); };
            tx.onabort = () => reject(tx.error);
          };
        });
      });
      await page.reload();
      await page.evaluate(() => {
        const w = window as unknown as { __pickerCalls: unknown[]; showDirectoryPicker: () => Promise<never> };
        w.__pickerCalls = [];
        const wait = () => new Promise<never>((_, reject) => {
          w.__pickerCalls.push({});
          window.addEventListener('cancel-access', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
        });
        w.showDirectoryPicker = wait;
        Object.assign(FileSystemDirectoryHandle.prototype, { requestPermission: wait });
      });
      const recent = page.getByRole('button', { name: /Handed over/ });
      await (action === 'Open' ? openButton(page) : recent).click();
      await expect.poll(() => pickerCalls(page)).toHaveLength(1);
      await page.keyboard.press('Meta+o');
      expect(await pickerCalls(page)).toHaveLength(1);
      await expect(openButton(page)).toBeDisabled();
      await expect(recent).toBeDisabled();
      await expect(page.getByRole('status')).toContainText(/folder picker|permission/i);
      await page.evaluate(() => window.dispatchEvent(new Event('cancel-access')));
      await expect(openButton(page)).toBeEnabled();
      await expect(recent).toBeEnabled();
    });
  }

  test('a page opened before a release says the app was updated, with a reload', async ({ page, context }) => {
    await fakePicker(context, 'folder');
    await page.goto('/');
    await seedPrivateFolder(page);
    // The release renamed the file that reads a chosen folder: the old name is gone.
    await page.route('**/assets/webFileSystem-*.js', (route) => route.fulfill({ status: 404, body: '' }));
    await openButton(page).click();

    await expect(page.getByText("Part of ArchCanvas couldn't load: it was updated since this page opened, or the connection dropped. Reload to keep working.")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(page.getByText('Failed to load project')).toHaveCount(0);
  });

  test('a cancelled picker leaves the start screen as it was', async ({ page, context }) => {
    await fakePicker(context, 'cancel');
    await page.goto('/');
    await openButton(page).click();
    await expect.poll(() => pickerCalls(page)).toHaveLength(1);
    await expect(page.getByText('Failed to load project')).toHaveCount(0);
    await expect(page.getByText('Open a project folder to get started.')).toBeVisible();
  });

  test('a picker that refuses is reported, not taken for a cancel', async ({ page, context }) => {
    await fakePicker(context, 'refuse');
    await page.goto('/');
    await openButton(page).click();
    await expect(page.getByText('Failed to load project')).toBeVisible();
    await expect(page.getByText("Couldn't open the folder: The request is not allowed in the current context.")).toBeVisible();
  });

  test('a chosen folder opens in place', async ({ page, context }) => {
    await fakePicker(context, 'folder');
    await page.goto('/');
    await seedPrivateFolder(page);
    await openButton(page).click();
    await expect.poll(() => projectName(page)).toBe('Handed over');
  });
});

test.describe('Open… with a project already open', () => {
  test('the picker shows in this tab, and the chosen folder opens in a new one', async ({ page, context }) => {
    await fakePicker(context, 'folder');
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await seedPrivateFolder(page);
    await openMemoryProject(page, { 'archcanvas/main.yaml': FIRST }, 'first');
    await expect.poll(() => projectName(page)).toBe('First');

    const [second] = await Promise.all([context.waitForEvent('page'), page.keyboard.press('ControlOrMeta+o')]);

    // Asked here, right after the key press: a picker a page shows on its own is refused.
    expect(await pickerCalls(page)).toEqual([{ clicked: true }]);
    await second.waitForLoadState();
    await expect.poll(() => projectName(second), { timeout: 15_000 }).toBe('Handed over');
    expect(await pickerCalls(second)).toEqual([]);
    expect(new URL(second.url()).search).toBe('');
    // The hand-off is used once and forgotten; the first tab keeps its project.
    expect(await handedOverKeys(second)).toEqual([]);
    expect(await projectName(page)).toBe('First');
  });

  test('a cancelled picker opens no tab', async ({ page, context }) => {
    await fakePicker(context, 'cancel');
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { 'archcanvas/main.yaml': FIRST }, 'first');
    await expect.poll(() => projectName(page)).toBe('First');
    await page.keyboard.press('ControlOrMeta+o');
    await expect.poll(() => pickerCalls(page)).toHaveLength(1);
    await page.waitForTimeout(300);
    expect(context.pages()).toHaveLength(1);
  });

  test('a failure shows in a banner above the canvas, even with the status bar hidden, and the project stays', async ({ page, context }) => {
    await fakePicker(context, 'refuse');
    await page.goto('/');
    await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
    await openMemoryProject(page, { 'archcanvas/main.yaml': FIRST }, 'first');
    await expect.poll(() => projectName(page)).toBe('First');
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__archcanvas_uiStore__.setState({ showStatusBar: false });
    });
    await page.keyboard.press('ControlOrMeta+o');
    const banner = page.getByRole('alert').filter({ hasText: "Couldn't open the folder" });
    await expect(banner).toContainText("Couldn't open the folder: The request is not allowed in the current context.");
    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
    expect(await projectName(page)).toBe('First');
  });
});
