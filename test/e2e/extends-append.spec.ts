import { expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REV, test } from './helpers/githubRoute';
import { fakeGitHub } from '../helpers/fakeGitHub';
import { openMemoryProject } from './helpers/memoryProject';

const ONPREM = resolve(import.meta.dirname, '../fixtures/format-v1/extends-append/onprem/.archcanvas/main.yaml');
const CAPTION = "Added to the base's list";

test('a patch whose lists use { append } opens, and its entries show with the caption', async ({ page, github }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The base is not reachable, so the patch's entries show on their own.
  github.serve(fakeGitHub([]));
  await page.goto('/');

  await openMemoryProject(page, { '.archcanvas/main.yaml': readFileSync(ONPREM, 'utf-8') }, 'onprem');

  await expect(page.getByRole('status').filter({ hasText: 'fixtures/extends-append is private or doesn\'t exist' })).toBeVisible();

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
  app: { git: https://github.com/fixtures/extends, rev: ${REV}, path: base }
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

test('a patch that deletes fields with null opens, validates and shows its entries', async ({ page, github }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  github.serve(fakeGitHub([]));
  await page.goto('/');

  await openMemoryProject(page, { '.archcanvas/main.yaml': NULLS }, 'nulls');

  await expect(page.getByRole('status').filter({ hasText: 'fixtures/extends is private or doesn\'t exist' })).toBeVisible();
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
