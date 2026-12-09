import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fakeGitHub } from '../helpers/fakeGitHub';
import { fixtureRepos, test } from './helpers/githubRoute';
import { memoryFiles, openMemoryProject } from './helpers/memoryProject';

const GROUP = resolve(import.meta.dirname, '../fixtures/format-v1/extends');
const node = (page: import('@playwright/test').Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);

const MAIN = resolve(GROUP, 'cluster/.archcanvas/main.yaml');

test('an extending project opens on its downloaded base and saves intact', async ({ page, github }) => {
  github.serve(fixtureRepos({ extends: GROUP }));
  const original = readFileSync(MAIN, 'utf-8');
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': original }, 'cluster');

  // The base is downloaded into the folder and its nodes show beside this project's zones.
  await expect(node(page, 'api')).toBeVisible();
  await expect(node(page, 'cluster')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /This project extends|Can't load/ })).toHaveCount(0);

  // Mark dirty and save; patch-only fields must survive.
  const saved = await page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const store = w.__archcanvas_fileStore__;
    store.getState().markDirty('__root__');
    await store.getState().save();
    return w.__files__.get('.archcanvas/main.yaml') as string;
  });
  expect(saved).toContain('extends: app');
  expect(saved).toContain('git: https://github.com/fixtures/extends');
  expect(saved).toContain('contains:');
  expect(saved).toContain('enforcedBy:');
  expect(saved).toContain('presigned-url');

  // Reopen from the saved content: the copy is already there and the base shows again.
  const copy = Object.keys(await memoryFiles(page)).filter((f) => f.startsWith('.archcanvas/vendor/'));
  expect(copy.length).toBeGreaterThan(0);
  await page.reload();
  await openMemoryProject(page, { '.archcanvas/main.yaml': saved }, 'cluster');
  await expect(node(page, 'api')).toBeVisible();
});

const REMOTE_WORKER = resolve(import.meta.dirname, '../fixtures/format-v1/extends/remote-worker/.archcanvas/main.yaml');

test('a typeless patch entry validates and opens in the detail panel', async ({ page, github }) => {
  // The base is not reachable, so the entry has no type to come from.
  github.serve(fakeGitHub([]));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  await openMemoryProject(page, { '.archcanvas/main.yaml': readFileSync(REMOTE_WORKER, 'utf-8') }, 'remote-worker');

  await expect(page.getByRole('status').filter({ hasText: 'fixtures/extends is private or doesn\'t exist' })).toBeVisible();

  // Validation runs on open (debounced); it must finish instead of throwing.
  await expect
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .poll(() => page.evaluate(() => (window as any).__archcanvas_validationStore__.getState().status))
    .toBe('done');

  // object-store only enriches a base node, so it has no type of its own.
  await page.locator('.react-flow__node[data-id="object-store"]').dispatchEvent('click');
  const panel = page.getByTestId('patch-entry-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('object-store');
  await expect(panel).toContainText('provider');
  await expect(panel).toContainText('MinIO');
  expect(errors).toEqual([]);
});
