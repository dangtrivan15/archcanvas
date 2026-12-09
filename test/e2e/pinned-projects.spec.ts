import { expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { fakeGitHub, filesFromFolder } from '../helpers/fakeGitHub';
import { OWNER, REV, test } from './helpers/githubRoute';
import { memoryFiles, openMemoryProject } from './helpers/memoryProject';
import { openCommandPalette } from './helpers/keyboard';

const BASE_FILES = filesFromFolder(resolve(import.meta.dirname, '../fixtures/format-v1/extends'));
const NEXT_REV = 'fedcba9876543210fedcba9876543210fedcba98';
const COPY = `.archcanvas/vendor/github.com/${OWNER}/extends/${REV}/base`;

const pinned = (rev: string) => `apiVersion: v1
# kept as written
extends: app
projects:
  app: { git: https://github.com/${OWNER}/extends, rev: ${rev}, path: base }
nodes:
  - id: cache
    type: compute/service
    add: true
    position: { x: 600, y: 300 }
`;

/** A base commit with one more node than BASE_FILES. */
const withQueue = (files: Record<string, string>) => ({
  ...files,
  'base/.archcanvas/main.yaml': files['base/.archcanvas/main.yaml'].replace(
    'edges:',
    '  - id: queue\n    type: compute/worker\nedges:',
  ),
});

const node = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const banner = (page: Page) => page.getByRole('status').filter({ hasText: /Downloading|Can't load|GitHub token|downloaded copy/ });

test('an extending project downloads its pinned base and shows the combined view', async ({ page, github }) => {
  github.serve(fakeGitHub([{ owner: OWNER, repo: 'extends', commits: { [REV]: BASE_FILES } }]));
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': pinned(REV) });

  for (const id of ['api', 'agent-runtime', 'object-store', 'cache']) await expect(node(page, id)).toBeVisible();
  await expect(banner(page)).toHaveCount(0);

  const files = await memoryFiles(page);
  expect(files['.archcanvas/.gitignore']).toBe('vendor/\n');
  expect(Object.keys(files)).toContain(`${COPY}/.archcanvas/.complete`);
  expect(Object.keys(files)).toContain(`${COPY}/.archcanvas/main.yaml`);
});

test('a private base asks for a token, then loads with it', async ({ page, github }) => {
  github.serve(
    fakeGitHub([{ owner: OWNER, repo: 'extends', private: true, commits: { [REV]: BASE_FILES } }], {
      tokens: { 'secret-token': [OWNER] },
    }),
  );
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': pinned(REV) });

  const form = page.getByRole('status').filter({ hasText: 'GitHub token' });
  await expect(form).toContainText('private or doesn\'t exist');
  await expect(node(page, 'agent-runtime')).toHaveCount(0);

  await page.getByLabel(`GitHub token for ${OWNER}`).fill('secret-token');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(node(page, 'agent-runtime')).toBeVisible();
  await expect(form).toHaveCount(0);
});

test('Update moves the pin in main.yaml, keeps its comment, and loads the new base', async ({ page, github }) => {
  github.serve(
    fakeGitHub([
      {
        owner: OWNER,
        repo: 'extends',
        branches: { main: NEXT_REV },
        commits: { [REV]: BASE_FILES, [NEXT_REV]: withQueue(BASE_FILES) },
      },
    ]),
  );
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': pinned(REV) });
  await expect(node(page, 'agent-runtime')).toBeVisible();
  await expect(node(page, 'queue')).toHaveCount(0);

  await openCommandPalette(page);
  await page.locator('[cmdk-input]').fill('Update pinned project');
  await page.getByRole('option', { name: /Update pinned project \(app\)/ }).click();

  await expect(node(page, 'queue')).toBeVisible();
  const files = await memoryFiles(page);
  expect(files['.archcanvas/main.yaml']).toBe(pinned(NEXT_REV));
  expect(files['.archcanvas/main.yaml']).toContain('# kept as written');
  expect(Object.keys(files)).toContain(`.archcanvas/vendor/github.com/${OWNER}/extends/${NEXT_REV}/base/.archcanvas/.complete`);
  await expect(page.getByTestId('pin-update-error')).toHaveCount(0);
});

test('a copy edited between loads is downloaded again and the banner says so', async ({ page, github }) => {
  const fake = fakeGitHub([{ owner: OWNER, repo: 'extends', commits: { [REV]: BASE_FILES } }]);
  github.serve(fake);
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': pinned(REV) });
  await expect(node(page, 'agent-runtime')).toBeVisible();
  const downloads = () => fake.requests.filter((r) => r.includes('raw.githubusercontent.com')).length;
  const first = downloads();

  await page.evaluate((path) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const files = (window as any).__files__ as Map<string, string>;
    files.set(path, files.get(path)! + '\n# edited by hand\n');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (window as any).__archcanvas_baseStore__.getState().load();
  }, `${COPY}/.archcanvas/main.yaml`);

  await expect(banner(page)).toContainText('the downloaded copy was changed or incomplete, so it was downloaded again');
  expect(downloads()).toBeGreaterThan(first);
  expect((await memoryFiles(page))[`${COPY}/.archcanvas/main.yaml`]).not.toContain('edited by hand');
  await expect(node(page, 'agent-runtime')).toBeVisible();
});

test('a rev changed in main.yaml on disk reloads the base at the new commit', async ({ page, github }) => {
  github.serve(
    fakeGitHub([
      {
        owner: OWNER,
        repo: 'extends',
        commits: { [REV]: BASE_FILES, [NEXT_REV]: withQueue(BASE_FILES) },
      },
    ]),
  );
  await page.goto('/');
  await openMemoryProject(page, { '.archcanvas/main.yaml': pinned(REV) });
  await expect(node(page, 'agent-runtime')).toBeVisible();
  await expect(node(page, 'queue')).toHaveCount(0);

  // What `git pull` or an agent does: rewrite the file under the open app.
  await page.evaluate((text) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((window as any).__files__ as Map<string, string>).set('.archcanvas/main.yaml', text);
  }, pinned(NEXT_REV));

  await expect(node(page, 'queue')).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('status').filter({ hasText: 'changed on disk' })).toHaveCount(0);
});
