import { expect } from '@playwright/test';
import { test } from './helpers/offlineRegistry';
import * as nodeFs from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import git from 'isomorphic-git';

/**
 * Git diff on a folder opened from the gate, read through the app's own WebFileSystem.
 *
 * The browser answers a file lookup on a folder's name with TypeMismatchError, not
 * NotFoundError, so a stat that only expected NotFoundError threw on every folder and `.git`
 * never counted as a repository. Other diff specs swap in a Node-backed file system and never
 * meet the browser's handles. Here the picker hands back a real directory handle in the site's
 * private storage, holding a small repository built with isomorphic-git: one commit, then one
 * node added to the working copy.
 */

const COMMITTED = `apiVersion: archcanvas/v1
project: { name: Diffed }
nodes:
  - { id: api, type: compute/service, position: { x: 0, y: 0 } }
  - { id: db, type: data/database, position: { x: 300, y: 0 } }
`;

const WORKING = `${COMMITTED}  - { id: cache, type: data/cache, position: { x: 600, y: 0 } }
`;

const FOLDER = 'diffed-repo';

/** Every file of a fresh repository, `.git` included, as base64 keyed by relative path. */
async function buildRepo(): Promise<{ path: string; b64: string }[]> {
  const dir = await mkdtemp(join(tmpdir(), 'archcanvas-diff-'));
  try {
    await mkdir(join(dir, 'archcanvas'));
    await writeFile(join(dir, 'archcanvas', 'main.yaml'), COMMITTED);
    await git.init({ fs: nodeFs, dir, defaultBranch: 'main' });
    await git.add({ fs: nodeFs, dir, filepath: 'archcanvas/main.yaml' });
    await git.commit({ fs: nodeFs, dir, message: 'first', author: { name: 'Test', email: 'test@example.com' } });
    await writeFile(join(dir, 'archcanvas', 'main.yaml'), WORKING);

    const files: { path: string; b64: string }[] = [];
    const walk = async (at: string) => {
      for (const entry of await readdir(at, { withFileTypes: true })) {
        const abs = join(at, entry.name);
        if (entry.isDirectory()) await walk(abs);
        else files.push({ path: relative(dir, abs), b64: (await readFile(abs)).toString('base64') });
      }
    };
    await walk(dir);
    return files;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test.describe('git diff on a real folder', () => {
  test('a picked folder with a .git shows the Diff Overlay, and the overlay finds the added node', async ({ page }) => {
    const files = await buildRepo();

    await page.addInitScript((folder) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).showDirectoryPicker = async () => {
        const opfs = await navigator.storage.getDirectory();
        return opfs.getDirectoryHandle(folder);
      };
    }, FOLDER);
    await page.goto('/');

    await page.evaluate(
      async ({ folder, files }) => {
        const opfs = await navigator.storage.getDirectory();
        await opfs.removeEntry(folder, { recursive: true }).catch(() => {});
        const root = await opfs.getDirectoryHandle(folder, { create: true });
        for (const { path, b64 } of files) {
          const parts = path.split('/');
          const name = parts.pop()!;
          let dir = root;
          for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
          const out = await (await dir.getFileHandle(name, { create: true })).createWritable();
          await out.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
          await out.close();
        }
      },
      { folder: FOLDER, files },
    );

    await page.getByRole('button', { name: /open…/i }).click();
    await expect(page.locator('[data-testid="main-canvas"] .react-flow__node[data-id="cache"]')).toBeVisible();

    const diffButton = page.getByRole('button', { name: /diff overlay/i });
    await expect(diffButton).toBeVisible();
    await diffButton.click();

    await expect
      .poll(() =>
        page.evaluate(() => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const s = (window as any).__archcanvas_diffStore__.getState();
          const root = s.canvasDiffs.get('__root__');
          return { error: s.error, enabled: s.enabled, added: root?.summary.nodesAdded ?? null };
        }),
      )
      .toEqual({ error: null, enabled: true, added: 1 });
  });
});
