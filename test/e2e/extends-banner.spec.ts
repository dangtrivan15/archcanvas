import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MAIN = resolve(import.meta.dirname,'../fixtures/format-v1/extends/cluster/.archcanvas/main.yaml');

test('an extending project opens with a banner and saves intact', async ({ page }) => {
  const original = readFileSync(MAIN, 'utf-8');
  await page.goto('/');

  await page.evaluate(async (content) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    const files = new Map<string, string>([['.archcanvas/main.yaml', content]]);
    const fs = {
      getName: () => 'cluster',
      getPath: () => null,
      readFile: async (p: string) => {
        if (!files.has(p)) throw new Error('ENOENT ' + p);
        return files.get(p)!;
      },
      writeFile: async (p: string, c: string) => { files.set(p, c); },
      exists: async (p: string) => p === '.archcanvas' || files.has(p),
      mkdir: async () => {},
      // A web project, so the opener asks for the base folder instead of giving up.
      getRootHandle: () => ({ name: 'x' }),
      listFiles: async () => [...files.keys()],
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__files__ = files;
    await store.getState().openProject(fs);
  }, original);

  const banner = page.getByRole('status').filter({ hasText: 'This project extends' });
  await expect(banner).toContainText('This project extends app');
  await expect(banner).toContainText('Choose that folder to see the combined view.');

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
  expect(saved).toContain('contains:');
  expect(saved).toContain('enforcedBy:');
  expect(saved).toContain('presigned-url');

  // Reopen from the saved content.
  await page.reload();
  await page.evaluate(async (content) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    const fs = {
      getName: () => 'cluster',
      getPath: () => null,
      readFile: async () => content,
      writeFile: async () => {},
      exists: async () => true,
      mkdir: async () => {},
      // A web project, so the opener asks for the base folder instead of giving up.
      getRootHandle: () => ({ name: 'x' }),
      listFiles: async () => [],
    };
    await store.getState().openProject(fs);
  }, saved);
  await expect(page.getByRole('status').filter({ hasText: 'This project extends app' })).toBeVisible();
});

const REMOTE_WORKER = resolve(import.meta.dirname, '../fixtures/format-v1/extends/remote-worker/.archcanvas/main.yaml');

test('a typeless patch entry validates and opens in the detail panel', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  await page.evaluate(async (content) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    const fs = {
      getName: () => 'remote-worker',
      getPath: () => null,
      readFile: async (p: string) => {
        if (p !== '.archcanvas/main.yaml') throw new Error('ENOENT ' + p);
        return content;
      },
      writeFile: async () => {},
      exists: async (p: string) => p === '.archcanvas' || p === '.archcanvas/main.yaml',
      mkdir: async () => {},
      // A web project, so the opener asks for the base folder instead of giving up.
      getRootHandle: () => ({ name: 'x' }),
      listFiles: async () => ['.archcanvas/main.yaml'],
    };
    await store.getState().openProject(fs);
  }, readFileSync(REMOTE_WORKER, 'utf-8'));

  await expect(page.getByRole('status').filter({ hasText: 'This project extends app' })).toBeVisible();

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
