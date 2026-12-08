import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ONPREM = resolve(import.meta.dirname, '../fixtures/format-v1/extends-append/onprem/.archcanvas/main.yaml');
const CAPTION = "Added to the base's list";

test('a patch whose lists use { append } opens, and its entries show with the caption', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  await page.evaluate(async (content) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    const fs = {
      getName: () => 'onprem',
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
  }, readFileSync(ONPREM, 'utf-8'));

  await expect(page.getByRole('status').filter({ hasText: 'This project extends cloud' })).toBeVisible();

  // Validation runs on open (debounced); it must finish instead of throwing on an append value.
  await expect
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .poll(() => page.evaluate(() => (window as any).__archcanvas_validationStore__.getState().status))
    .toBe('done');

  // api only enriches a base node: the shape users write most. It opens in the patch-entry panel.
  await page.locator('.react-flow__node[data-id="api"]').dispatchEvent('click');
  const entry = page.getByTestId('patch-entry-panel');
  await expect(entry).toBeVisible();
  await expect(entry).toContainText('src/onprem-api.go');
  await expect(entry).toContainText('Runs on the rack');
  await expect(entry.getByText(CAPTION)).toHaveCount(2);
  await expect(entry).not.toContainText('append:');

  // ledger is added with a type: its notes and code tabs list the entries under the caption.
  await page.locator('.react-flow__node[data-id="ledger"]').dispatchEvent('click');
  await page.getByRole('tab', { name: 'notes' }).click();
  const notes = page.getByRole('tabpanel');
  await expect(notes).toContainText('Keeps the local ledger');
  await expect(notes.getByText(CAPTION)).toBeVisible();
  await page.getByRole('tab', { name: 'code' }).click();
  const code = page.getByRole('tabpanel');
  await expect(code).toContainText('src/ledger.go');
  await expect(code.getByText(CAPTION)).toBeVisible();

  expect(errors).toEqual([]);
});

const NULLS = `apiVersion: v1
extends: app
projects:
  app: { path: ../base }
description: null
nodes:
  - id: api
    description: null
    codeRefs: null
    args: null
    position: null
  - id: ledger
    type: data/database
    add: true
    codeRefs: null
    notes: null
    position: null
edges:
  - from: { node: api }
    to: { node: ledger }
    entities: null
    label: null
entities:
  - name: Order
    codeRefs: null
`;

test('a patch that deletes fields with null opens, validates and shows its entries', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');

  await page.evaluate(async (content) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as any).__archcanvas_fileStore__;
    const fs = {
      getName: () => 'nulls',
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
  }, NULLS);

  await expect(page.getByRole('status').filter({ hasText: 'This project extends app' })).toBeVisible();
  await expect
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .poll(() => page.evaluate(() => (window as any).__archcanvas_validationStore__.getState().status))
    .toBe('done');

  await page.locator('.react-flow__node[data-id="api"]').dispatchEvent('click');
  await expect(page.getByTestId('patch-entry-panel')).toContainText('codeRefs');

  await page.locator('.react-flow__node[data-id="ledger"]').dispatchEvent('click');
  await page.getByRole('tab', { name: 'notes' }).click();
  await expect(page.getByRole('tabpanel')).not.toContainText("Added to the base's list");
  await page.getByRole('tab', { name: 'code' }).click();
  await expect(page.getByRole('tabpanel')).toBeVisible();

  expect(errors).toEqual([]);
});
