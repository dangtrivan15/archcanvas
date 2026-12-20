import { expect, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DOT_FOLDERS_LEFT_OUT, NEEDS_APPLE_WEBKIT, pickFolder, webkitOffMac } from './helpers/folderPick';
import { test as base } from './helpers/offlineRegistry';
import { openUnmarkedMemoryProject } from './helpers/memoryProject';
import { node } from './helpers/zoneProject';

/**
 * A browser without folder access (Safari, Firefox, every iPad browser) opens a view-only copy: the
 * picked folder's `archcanvas/` files are copied into the site's private storage. The copy is listed
 * under Recent, reopens with no pick, can be replaced or kept beside a newer one, and removed.
 *
 * The picker is the browser's own file chooser for `<input type="file" webkitdirectory>`; Playwright
 * answers it with a folder on disk.
 */

/**
 * Playwright's WebKit gives a page no private storage in its default contexts, which keep nothing on
 * disk: `navigator.storage.getDirectory()` rejects with UnknownError. A persistent context has it, as
 * Safari outside Private Browsing does, so on WebKit each test runs in a new one with the project's
 * device settings.
 */
const test = base.extend({
  context: async (
    { context, browserName, playwright, launchOptions, headless, viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL, serviceWorkers },
    use,
  ) => {
    if (browserName !== 'webkit') {
      await use(context);
      return;
    }
    const profile = await mkdtemp(path.join(os.tmpdir(), 'archcanvas-webkit-'));
    const persistent = await playwright.webkit.launchPersistentContext(profile, {
      ...launchOptions,
      headless,
      viewport,
      userAgent,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      baseURL,
      serviceWorkers,
    });
    await use(persistent);
    await persistent.close();
    await rm(profile, { recursive: true, force: true });
  },
});

const FIXTURE = 'test/fixtures/copy-project';
const NO_PROJECT_TEXT = 'This folder has no ArchCanvas project.';
const NOT_A_PROJECT_TEXT =
  'This folder\'s archcanvas/main.yaml isn\'t an ArchCanvas project file: it has no "apiVersion: archcanvas/v1" line.';
const GONE_TEXT = 'This copy is gone — pick the folder again';

/** The fixture project with one more node: the same project, changed since the first copy. */
const CHANGED = `apiVersion: archcanvas/v1
project:
  name: Copy Project
nodes:
  - { id: api, type: compute/service, displayName: API, position: { x: 0, y: 0 } }
  - { id: db, type: data/database, displayName: DB, position: { x: 400, y: 0 } }
  - { id: cache, type: compute/service, displayName: Cache, position: { x: 0, y: 300 } }
`;

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
  });
});

/** A folder written for this test, holding `files` (paths relative to it). */
async function folderOnDisk(dir: string, files: Record<string, string>): Promise<string> {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  return dir;
}

const openFolderToView = (page: Page) => () => page.getByRole('button', { name: 'Open a folder to view' }).click();

const fileOpen = (page: Page) => async () => {
  await page.getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: /^Open…/ }).click();
};

// Exact: a string name is otherwise a substring, and Recent entries say "view only · copied …".
const viewOnlyChip = (page: Page) => page.getByRole('button', { name: 'View only', exact: true });

/** The start screen's Recent entries for copies of the fixture project. */
const recentCopies = (page: Page) => page.getByRole('button', { name: /^Copy Project\s*view only · copied / });

/** The files of every copy in the site's private storage, by copy id. */
const storedCopies = (page: Page) =>
  page.evaluate(async () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const root: any = await navigator.storage.getDirectory();
    let copies: any;
    try {
      copies = await root.getDirectoryHandle('snapshots');
    } catch {
      return {};
    }
    const walk = async (dir: any, prefix: string, into: string[]) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'file') into.push(prefix + name);
        else await walk(handle, `${prefix}${name}/`, into);
      }
    };
    const out: Record<string, string[]> = {};
    for await (const [id, handle] of copies.entries()) {
      const files: string[] = [];
      await walk(handle, '', files);
      out[id] = files.sort();
    }
    return out;
    /* eslint-enable @typescript-eslint/no-explicit-any */
  });

test.describe('view-only copies @view', () => {
  // Decided from the worker's browser, before any fixture runs.
  test.skip(({ browserName }) => browserName === 'webkit', DOT_FOLDERS_LEFT_OUT);

  test('a picked folder opens view only, and after a reload Recent reopens it with no pick', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText("ArchCanvas copies the project's archcanvas files and opens them view only.")).toBeVisible();
    await expect(page.getByText('Adding ArchCanvas to the Home Screen keeps copies longer.')).toBeVisible();

    await pickFolder(page, FIXTURE, openFolderToView(page));
    await expect(node(page, 'api')).toBeVisible();
    await expect(viewOnlyChip(page)).toBeVisible();
    // Only the project's files were copied; the README beside `archcanvas/` was not.
    expect(Object.values(await storedCopies(page))).toEqual([['archcanvas/main.yaml']]);

    await page.reload();
    let chooserShown = false;
    page.on('filechooser', () => (chooserShown = true));
    await expect(recentCopies(page)).toHaveCount(1);
    await recentCopies(page).click();
    await expect(node(page, 'db')).toBeVisible();
    await expect(viewOnlyChip(page)).toBeVisible();
    expect(chooserShown).toBe(false);
  });

  test('File → Open… picks again; the same project asks first, and Replace refreshes the copy', async ({ page }, testInfo) => {
    const changed = await folderOnDisk(testInfo.outputPath('changed'), { 'archcanvas/main.yaml': CHANGED });
    await page.goto('/');
    await pickFolder(page, FIXTURE, openFolderToView(page));
    await expect(node(page, 'api')).toBeVisible();
    const [firstId] = Object.keys(await storedCopies(page));

    // Cancel, which a tap reaches (an iPad has no Escape), changes nothing.
    await pickFolder(page, changed, fileOpen(page));
    const prompt = page.getByRole('alertdialog');
    await expect(prompt).toContainText('Replace the copy of Copy Project?');
    await prompt.getByRole('button', { name: 'Cancel' }).click();
    await expect(prompt).toHaveCount(0);
    await expect(node(page, 'api')).toBeVisible();
    await expect(node(page, 'cache')).toHaveCount(0);
    expect(Object.keys(await storedCopies(page))).toEqual([firstId]);

    await pickFolder(page, changed, fileOpen(page));
    await expect(prompt).toContainText('Replace the copy of Copy Project?');
    await prompt.getByRole('button', { name: 'Replace' }).click();

    await expect(node(page, 'cache')).toBeVisible();
    await expect(viewOnlyChip(page)).toBeVisible();
    expect(Object.keys(await storedCopies(page))).toEqual([firstId]);
    await page.reload();
    await expect(recentCopies(page)).toHaveCount(1);
  });

  test('⌘O picks again; Keep both keeps the first copy beside the new one, and Recent lists both', async ({ page }, testInfo) => {
    const changed = await folderOnDisk(testInfo.outputPath('changed'), { 'archcanvas/main.yaml': CHANGED });
    await page.goto('/');
    await pickFolder(page, FIXTURE, openFolderToView(page));
    await expect(node(page, 'api')).toBeVisible();
    // Copy times are shown to the second, and a person takes longer than that to pick again; this test doesn't.
    const firstAt = await page.evaluate(
      () => (JSON.parse(localStorage.getItem('archcanvas:recentProjects') ?? '[]') as { copiedAt: number }[])[0].copiedAt,
    );
    await page.waitForFunction((at) => Date.now() >= at + 1000, firstAt);

    await pickFolder(page, changed, () => page.keyboard.press('ControlOrMeta+o'));
    await page.getByRole('alertdialog').getByRole('button', { name: 'Keep both' }).click();
    await expect(node(page, 'cache')).toBeVisible();
    expect(Object.keys(await storedCopies(page))).toHaveLength(2);

    // Open Recent lists both, newest first; the older one is the first copy, without the new node.
    await page.getByRole('menuitem', { name: 'File' }).click();
    await page.getByRole('menuitem', { name: 'Open Recent' }).click();
    const entries = page.getByRole('menuitem', { name: /^Copy Project/ });
    await expect(entries).toHaveCount(2);
    // Made seconds apart, so both would read "just now": each shows its copy time instead.
    const menuLabels = await entries.allTextContents();
    for (const label of menuLabels) expect(label).toMatch(/view only · copied today \d{1,2}:\d{2}:\d{2}/);
    expect(new Set(menuLabels).size).toBe(2);
    await entries.nth(1).click();
    // The newer copy has `api` too: wait for `cache` to go, then for the older copy to show.
    await expect(node(page, 'cache')).toHaveCount(0);
    await expect(node(page, 'api')).toBeVisible();
    await expect(viewOnlyChip(page)).toBeVisible();

    await page.reload();
    await expect(recentCopies(page)).toHaveCount(2);
    const labels = await recentCopies(page).allTextContents();
    for (const label of labels) expect(label).toMatch(/view only · copied today \d{1,2}:\d{2}:\d{2}/);
    expect(new Set(labels).size).toBe(2);
  });

  test('Remove deletes the copy', async ({ page }) => {
    await page.goto('/');
    await pickFolder(page, FIXTURE, openFolderToView(page));
    await expect(node(page, 'api')).toBeVisible();
    await page.reload();

    await page.getByRole('button', { name: /^Remove Copy Project, copied / }).click();

    await expect(recentCopies(page)).toHaveCount(0);
    expect(await storedCopies(page)).toEqual({});
    await page.reload();
    await expect(page.getByRole('button', { name: 'Open a folder to view' })).toBeVisible();
    await expect(recentCopies(page)).toHaveCount(0);
  });

  test("a copy deleted behind the app's back says it is gone, and leaves Recent", async ({ page }) => {
    await page.goto('/');
    await pickFolder(page, FIXTURE, openFolderToView(page));
    await expect(node(page, 'api')).toBeVisible();
    await page.reload();
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const copies = await root.getDirectoryHandle('snapshots');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for await (const id of (copies as any).keys()) await copies.removeEntry(id, { recursive: true });
    });

    await recentCopies(page).click();

    await expect(page.getByText(GONE_TEXT)).toBeVisible();
    await expect(recentCopies(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open a folder to view' })).toBeVisible();
  });
});

test.describe('view-only copies in every browser @view', () => {
  test.skip(({ browserName }) => webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);

  // What every copy is stored in: on WebKit this proves the persistent context provides it.
  test("a file written to the site's private storage reads back", async ({ page }) => {
    await page.goto('/');
    const text = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const file = await root.getFileHandle('private-storage-check.txt', { create: true });
      const writable = await file.createWritable();
      await writable.write('kept in private storage');
      await writable.close();
      return (await (await root.getFileHandle('private-storage-check.txt')).getFile()).text();
    });
    expect(text).toBe('kept in private storage');
  });

  test('a folder without a project is refused, and nothing is copied', async ({ page }, testInfo) => {
    const notes = await folderOnDisk(testInfo.outputPath('notes'), { 'todo.md': '- nothing to see' });
    await page.goto('/');

    await pickFolder(page, notes, openFolderToView(page));

    await expect(page.getByText(NO_PROJECT_TEXT)).toBeVisible();
    await expect(recentCopies(page)).toHaveCount(0);
    expect(await storedCopies(page)).toEqual({});
  });

  // Someone else's archcanvas/main.yaml is never onboarded over, with folder access or as a copy.
  for (const viewOnly of [false, true]) {
    test(`a folder whose archcanvas/main.yaml is another tool's file is refused, never onboarded${viewOnly ? ' (copy)' : ''}`, async ({ page }) => {
      await page.goto('/');
      await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__archcanvas_fileStore__);
      const configMap = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: settings\n';
      await openUnmarkedMemoryProject(page, { 'archcanvas/main.yaml': configMap }, viewOnly);

      await expect(page.getByText(NOT_A_PROJECT_TEXT)).toBeVisible();
      await expect(page.getByText('Failed to load project')).toBeVisible();
      expect(await page.evaluate(() => [...((window as any).__files__ as Map<string, string>)])).toEqual([
        ['archcanvas/main.yaml', configMap],
      ]);
    });
  }
});
