import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { cpSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { NEEDS_APPLE_WEBKIT, pickFolder, webkitOffMac } from './helpers/folderPick';
import { openViewOnlyMemoryProject, projectFilesIn } from './helpers/memoryProject';
import { REGISTRY_HOST } from './helpers/offlineRegistry';
import { test } from './helpers/webkitStorage';
import { boxOf, centre, node } from './helpers/zoneProject';
import { waitForViewportToSettle } from './e2e-helpers';

/**
 * M1's two promises, over the whole path: a view-only session never writes, and the kit never calls the
 * network. Each writer and fetcher has its own gate and its own tests; these fail when a gate on the path from
 * opening a copy to browsing it stops holding.
 *
 * - The write spy records every write *attempt* on the project's file system in `window.__writes__`, the ones
 *   the app's write gate refused included. A view-only file system refuses a write before storage sees it, so
 *   only attempts show a missed gate.
 * - The network guard records every request to another origin and lets none leave the machine. Before the
 *   project is handed to the app, the website's start-up registry call (answered by the offline registry
 *   fixture) and a copy's base download at pick time are the shell's. From then on there must be none.
 *
 * The fixture is a project folder as a person picks it: a project extending a base that is saved in its
 * `vendor/` at the revision it references, an older revision nothing references, a community type in
 * `nodedefs/`, and the lockfile that records it as one. The `complete.json` marker of a saved base lists each of
 * its files' git blob ids (`git hash-object <file>`): edit a file under `vendor/` and its id must change too.
 */

// A page a service worker controls sends requests through it, out of the guard's sight.
test.use({ serviceWorkers: 'block' });

const FIXTURE = 'test/fixtures/view-only';
const VENDOR = 'archcanvas/vendor/github.com/fixtures/extends';
/** The base, saved at the revision main.yaml references. */
const BASE = `${VENDOR}/0123456789abcdef0123456789abcdef01234567`;
/** An earlier revision of the base that nothing references. */
const OLD_BASE = `${VENDOR}/fedcba9876543210fedcba9876543210fedcba98`;
const LOCKFILE = 'archcanvas/registry.lock.yaml';

const NOT_SAVED = "The base project app wasn't saved with this copy. Showing this project's own parts.";
const GITHUB = /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//;

interface NetworkGuard {
  /** Requests to other origins before the app was handed the project, as `METHOD url`. */
  beforeOpen: string[];
  /** Requests to other origins from the moment the app was handed the project: there must be none. */
  afterOpen: string[];
  /** A project is being opened: later requests count as its own. */
  opening(): void;
  /** A new page load: its requests count as before-open again, until the next opening. */
  newPage(): void;
}

const urlOf = (entry: string) => entry.slice(entry.indexOf(' ') + 1);
const toRegistry = (entries: string[]) => entries.filter((e) => REGISTRY_HOST.test(urlOf(e)));
/** The requests in `entries` other than the website's registry calls. */
const notRegistry = (entries: string[]) => entries.filter((e) => !REGISTRY_HOST.test(urlOf(e)));

async function guardNetwork(page: Page, appOrigin: string): Promise<NetworkGuard> {
  let opened = false;
  const guard: NetworkGuard = {
    beforeOpen: [],
    afterOpen: [],
    opening: () => (opened = true),
    newPage: () => (opened = false),
  };
  // Registered after the offline registry fixture's route, so it runs first and sees what that fixture answers.
  await page.route('**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!/^https?:$/.test(url.protocol) || url.origin === appOrigin) return route.fallback();
    (opened ? guard.afterOpen : guard.beforeOpen).push(`${request.method()} ${request.url()}`);
    if (REGISTRY_HOST.test(request.url())) return route.fallback();
    return route.abort();
  });
  // The page awaits it just before the app is handed the project (spyOnOpen).
  await page.exposeFunction('__projectOpening__', () => guard.opening());
  return guard;
}

/**
 * Loads the website with a clock the test can move, and waits until the guard has seen the website's
 * start-up registry call: a project opened later must not repeat it.
 */
async function start(page: Page, guard: NetworkGuard) {
  await page.clock.install();
  await page.goto('/');
  await expect.poll(() => toRegistry(guard.beforeOpen).length).toBeGreaterThan(0);
}

/** Loads the website again, and waits for its start-up registry call. */
async function reload(page: Page, guard: NetworkGuard) {
  const seen = toRegistry(guard.beforeOpen).length;
  guard.newPage();
  await page.reload();
  await expect.poll(() => toRegistry(guard.beforeOpen).length).toBeGreaterThan(seen);
}

/**
 * From the moment the app is handed a project, before it reads a byte: the guard counts later requests as
 * the project's, and every write attempt on the project's file system goes to `window.__writes__`. The file
 * system object is patched in place, under the write gate the app puts in front of it; a write the gate
 * refuses never reaches it, so `__writes__` also lists the gate's refusals.
 *
 * Each open hands the project to a new session, made as the open starts: the spy wraps each new session's
 * open as the session becomes the website's, before the shell calls it, and reads the refusals from the
 * session on screen.
 */
async function spyOnOpen(page: Page): Promise<void> {
  await page.evaluate(() => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = window as any;
    const attempts: string[] = [];
    Object.defineProperty(w, '__writes__', {
      configurable: true,
      // Looked up on each read: the hook follows the website's current session.
      get: () => [...attempts, ...(w.__archcanvas_fileStore__.getState().fs?.refused ?? [])],
    });
    w.__archcanvas_subscribeSession__(() => {
      // The new session's store: it is current while its subscribers run.
      const store = w.__archcanvas_fileStore__;
      const open = store.getState().openProject;
      store.setState({
        openProject: async (source: { fs: Record<string, (...args: unknown[]) => unknown> }) => {
          await w.__projectOpening__();
          const fs = source.fs;
          for (const method of ['writeFile', 'mkdir', 'deleteFile']) {
            const write = fs[method];
            fs[method] = (at: unknown, ...rest: unknown[]) => {
              attempts.push(`${method} ${at}`);
              return write.call(fs, at, ...rest);
            };
          }
          w.__spiedFs__ = fs;
          return open(source);
        },
      });
    });
    /* eslint-enable @typescript-eslint/no-explicit-any */
  });
}

/** The fixture folder less `drop` (paths inside it), as a new folder on disk. */
function fixtureWithout(testInfo: TestInfo, drop: string[]): string {
  const folder = testInfo.outputPath('storefront');
  cpSync(FIXTURE, folder, { recursive: true });
  for (const p of drop) rmSync(path.join(folder, p), { recursive: true, force: true });
  return folder;
}

/** The fixture's project files less `drop`, by project-relative path. */
function fixtureFiles(drop: string[] = []): Record<string, string> {
  const dropped = (p: string) => drop.some((d) => p === d || p.startsWith(`${d}/`));
  return Object.fromEntries(Object.entries(projectFilesIn(FIXTURE)).filter(([p]) => !dropped(p)));
}

/** How the fixture reaches the app. */
interface Opening {
  title: string;
  /** Whether the opening keeps a copy in the site's private storage, which Linux WebKit lacks. */
  needsPrivateStorage: boolean;
  /** Opens the fixture, less the paths in `drop`, view only. */
  open(page: Page, guard: NetworkGuard, testInfo: TestInfo, drop?: string[]): Promise<void>;
  /** Whether a pick copies the folder first: a base not in the folder is then looked for on GitHub. */
  picks: boolean;
}

const throughTheCopyFlow: Opening = {
  title: 'a picked copy',
  needsPrivateStorage: true,
  picks: true,
  async open(page, _guard, testInfo, drop = []) {
    const folder = drop.length === 0 ? FIXTURE : fixtureWithout(testInfo, drop);
    await spyOnOpen(page);
    await pickFolder(page, folder, () => page.getByRole('button', { name: 'Open a folder to view' }).click());
  },
};

/** The same files handed in as memory, the way a host that supplies ArchCanvas its files does. */
const fromMemory: Opening = {
  title: 'the same files opened from memory',
  needsPrivateStorage: false,
  picks: false,
  async open(page, guard, _testInfo, drop = []) {
    guard.opening();
    // The helper lists each write attempt in `window.__writes__`.
    await openViewOnlyMemoryProject(page, fixtureFiles(drop), 'storefront');
  },
};

const writes = (page: Page) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => (window as any).__writes__ as string[]);

/** The files of the one copy in the site's private storage, by path inside the copy. */
const storedCopy = (page: Page) =>
  page.evaluate(async () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const copies: any = await (await navigator.storage.getDirectory()).getDirectoryHandle('snapshots');
    const files: Record<string, string> = {};
    const walk = async (dir: any, prefix: string) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'file') files[prefix + name] = await (await handle.getFile()).text();
        else await walk(handle, `${prefix}${name}/`);
      }
    };
    const ids: string[] = [];
    for await (const [id, handle] of copies.entries()) {
      ids.push(id);
      await walk(handle, '');
    }
    if (ids.length !== 1) throw new Error(`expected one copy, found ${ids.length}`);
    return files;
    /* eslint-enable @typescript-eslint/no-explicit-any */
  });

/** A store, through the hook the app gives tests. */
const store = (page: Page, name: 'fileStore' | 'registryStore' | 'registryStatus') =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluateHandle((n) => (window as any)[`__archcanvas_${n}__`], name);

/** A press as the device makes one: a tap on a touch screen, a click otherwise. */
const press = (target: Locator, touch: boolean) => (touch ? target.tap() : target.click());

/** A double-click, or on a touch screen a double-tap, on the project's own subsystem; and the dive's zoom played out. */
async function diveIntoBilling(page: Page, touch: boolean) {
  // A tap lands where the node was when its box was read: a refit after the base or the types settle moves it.
  await waitForViewportToSettle(page);
  if (touch) {
    const at = centre(await boxOf(page, 'billing'));
    await page.touchscreen.tap(at.x, at.y);
    await page.touchscreen.tap(at.x, at.y);
  } else {
    await node(page, 'billing').dblclick();
  }
  await expect(node(page, 'audit')).toBeVisible();
  await waitForViewportToSettle(page);
}

const breadcrumbRoot = (page: Page) => page.getByTestId('breadcrumb').getByText('Root', { exact: true });
const banner = (page: Page, text: string | RegExp) => page.getByRole('status').filter({ hasText: text });

/**
 * A save attempt. ⌘S as a person presses it; then the store's save with the root canvas dirty, as the
 * File menu calls it. In a view-only project every route to save is hidden or gated and nothing becomes
 * dirty, so only driving the store directly shows whether save's own gate holds.
 */
async function trySaving(page: Page) {
  await page.keyboard.press('ControlOrMeta+s');
  const fileStore = await store(page, 'fileStore');
  await fileStore.evaluate(async (s) => {
    s.getState().markDirty('__root__');
    await s.getState().save();
    s.getState().markClean('__root__');
  });
  expect(await fileStore.evaluate((s) => s.getState().error)).toBeNull();
}

/** Exports the canvas as SVG from the File menu, and returns the file's text. */
async function exportSvg(page: Page, touch: boolean): Promise<string> {
  // Playwright can't answer Chromium's save picker, so where there is one it fails, and the app downloads the
  // file as it does where there is none (WebKit). Playwright catches the download.
  await page.evaluate(() => {
    if (!('showSaveFilePicker' in window)) return;
    (window as unknown as Record<string, unknown>).showSaveFilePicker = async () => {
      throw new Error('E2E: no save picker');
    };
  });
  await press(page.getByRole('menuitem', { name: 'File' }), touch);
  await press(page.getByRole('menuitem', { name: /^Export…/ }), touch);
  const dialog = page.getByRole('dialog');
  const download = page.waitForEvent('download');
  await press(dialog.getByRole('button', { name: 'Export' }), touch);
  const svg = readFileSync((await (await download).path())!, 'utf-8');
  await expect(dialog).toHaveCount(0);
  return svg;
}

async function toggleTheme(page: Page, touch: boolean) {
  const button = page.getByRole('button', { name: /^(Light mode|Dark mode|System \(auto\))$/ });
  const before = await button.getAttribute('aria-label');
  await press(button, touch);
  await expect(button).not.toHaveAttribute('aria-label', before!);
}

/**
 * Nothing written and nothing requested, up to now and after the website's 5-minute registry poll would have
 * fired: opening a project must stop the poll the website started before any project was open.
 */
async function expectNothingWrittenOrRequested(page: Page, guard: NetworkGuard, via: Opening) {
  if (via.picks) {
    // The spy is on the file system the app reads the project through, under its write gate: the app was
    // handed it by openProject.
    const spied = await (await store(page, 'fileStore')).evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (s) => s.getState().source.fs.inner === (window as any).__spiedFs__,
    );
    expect(spied).toBe(true);
  }
  const registry = await store(page, 'registryStatus');
  await registry.evaluate((s) => s.setState({ remoteStatus: 'unknown' }));
  await page.clock.fastForward('05:01');
  // A poll that ran has set the status ('checking', then the answer): this one is the test's own.
  expect(await registry.evaluate((s) => s.getState().remoteStatus)).toBe('unknown');

  expect(await writes(page)).toEqual([]);
  expect(guard.afterOpen).toEqual([]);
}

/** The project's own parts, with the warning that its base is missing; a dive into its own subsystem. */
async function expectOwnPartsOnly(page: Page, touch: boolean) {
  await expect(banner(page, NOT_SAVED)).toBeVisible();
  await expect(node(page, 'gateway')).toBeVisible();
  await expect(node(page, 'billing')).toBeVisible();
  await expect(node(page, 'api')).toHaveCount(0);
  await waitForViewportToSettle(page);
  await diveIntoBilling(page, touch);
  await press(breadcrumbRoot(page), touch);
  await expect(node(page, 'gateway')).toBeVisible();
}

for (const via of [throughTheCopyFlow, fromMemory]) {
  test.describe(`view-only guarantees, ${via.title} @view`, () => {
    test.skip(({ browserName }) => via.needsPrivateStorage && webkitOffMac(browserName), NEEDS_APPLE_WEBKIT);

    test.beforeEach(async ({ context }) => {
      // A browser without folder access, which every iPad browser is: Open makes a view-only copy.
      await context.addInitScript(() => {
        delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
      });
    });

    test('never writes, never calls out', async ({ page, baseURL, hasTouch }, testInfo) => {
      const guard = await guardNetwork(page, new URL(baseURL!).origin);
      await start(page, guard);
      await via.open(page, guard, testInfo);

      // The base comes from the saved revision; the older one is never read, and no base was looked for.
      await expect(node(page, 'api')).toBeVisible();
      await expect(node(page, 'gateway')).toBeVisible();
      await expect(page.getByRole('button', { name: 'View only', exact: true })).toBeVisible();
      await expect(node(page, 'legacy-queue')).toHaveCount(0);
      await expect(banner(page, /wasn't saved|Can't load/)).toHaveCount(0);
      // Before the open, only the website's start-up call: the saved base was found intact, so nothing was downloaded.
      expect(notRegistry(guard.beforeOpen)).toEqual([]);

      // Dive, select and inspect: the community type is known, so the details name it and show its argument.
      await diveIntoBilling(page, hasTouch);
      await expect(node(page, 'audit').getByText('Unknown type')).toHaveCount(0);
      await press(node(page, 'audit'), hasTouch);
      await expect(page.getByRole('heading', { name: 'Audit Trail', exact: true })).toBeVisible();
      await expect(page.getByText('Audit Log', { exact: true })).toBeVisible();
      await expect(page.getByRole('tabpanel').getByText('90 days', { exact: true })).toBeVisible();

      await trySaving(page);
      expect(await exportSvg(page, hasTouch)).toContain('Audit Trail');
      await toggleTheme(page, hasTouch);
      await press(breadcrumbRoot(page), hasTouch);
      await expect(node(page, 'api')).toBeVisible();

      await expectNothingWrittenOrRequested(page, guard, via);
      await expect(page.getByText(/Failed to save/)).toHaveCount(0);
      if (via.picks) {
        // The copy holds the project and its saved base, not the older revision, as picked: nothing wrote to it.
        expect(await storedCopy(page)).toEqual(fixtureFiles([OLD_BASE]));
      }
    });

    test('a base not in the copy: the own parts show with a warning, and nothing is requested', async ({ page, baseURL, hasTouch }, testInfo) => {
      const guard = await guardNetwork(page, new URL(baseURL!).origin);
      await start(page, guard);
      await via.open(page, guard, testInfo, [BASE]);

      await expectOwnPartsOnly(page, hasTouch);
      await expectNothingWrittenOrRequested(page, guard, via);
      const asked = notRegistry(guard.beforeOpen);
      if (!via.picks) {
        expect(asked).toEqual([]);
        return;
      }
      // Copying looked for the base on GitHub, the shell's job at pick time, and asked nothing else; the guard refused it.
      expect(asked).not.toEqual([]);
      expect(asked.filter((e) => !GITHUB.test(urlOf(e)))).toEqual([]);

      // Reopened from Recent, with no pick: the website's start-up call, and from the click on, no request at all.
      const seen = guard.beforeOpen.length;
      await reload(page, guard);
      await spyOnOpen(page);
      guard.opening();
      await page.getByRole('button', { name: /^Storefront\s*view only · copied / }).click();
      await expectOwnPartsOnly(page, hasTouch);
      await expectNothingWrittenOrRequested(page, guard, via);
      expect(notRegistry(guard.beforeOpen.slice(seen))).toEqual([]);
    });

    test('a copy without a lockfile keeps the one made for it in memory', async ({ page, baseURL }, testInfo) => {
      const guard = await guardNetwork(page, new URL(baseURL!).origin);
      await start(page, guard);
      await via.open(page, guard, testInfo, [LOCKFILE]);

      await expect(node(page, 'api')).toBeVisible();
      const registry = await store(page, 'registryStore');
      await expect.poll(() => registry.evaluate((s) => s.getState().lockfile !== null)).toBe(true);
      await expectNothingWrittenOrRequested(page, guard, via);
      expect(notRegistry(guard.beforeOpen)).toEqual([]);
    });
  });
}
