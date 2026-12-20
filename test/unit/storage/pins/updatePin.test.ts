import { describe, it, expect, vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { LinkNotFollowedError } from '@/platform/pathGuard';
import { PinError } from '@/storage/pins/pin';
import { updatePin } from '@/storage/pins/updatePin';
import { copyDir, parsePin } from '@/storage/pins/pin';
import type { EnsureDeps } from '@/storage/pins/ensurePin';
import { fakeGitHub } from '../../../helpers/fakeGitHub';

const OLD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FILES = { 'svc/archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: Svc\n' };
const MAIN = 'archcanvas/main.yaml';

function github() {
  return fakeGitHub([
    {
      owner: 'acme',
      repo: 'proj',
      branches: { main: HEAD },
      commits: { [OLD]: FILES, [HEAD]: FILES },
    },
  ]);
}

const entry = (rev?: string) =>
  `    git: https://github.com/acme/proj\n${rev ? `    rev: ${rev}  # pinned\n` : ''}    path: svc\n`;
const main = (rev?: string) => `# my project\nproject:\n  name: App\nprojects:\n  core:\n${entry(rev)}`;

async function setup(text: string) {
  const fs = new InMemoryFileSystem();
  await fs.writeFile('archcanvas/main.yaml', text);
  const fake = github();
  const deps: EnsureDeps = { fetch: fake.fetch, tokenFor: async () => undefined };
  return { fs, deps };
}

describe('updatePin', () => {
  it('moves rev to the default branch head, keeping the file layout', async () => {
    const { fs, deps } = await setup(main(OLD));
    const result = await updatePin(fs, 'core', deps);
    expect(result).toEqual({ name: 'core', from: OLD, to: HEAD, branch: 'main', changed: true });
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(main(HEAD));
  });

  it('adds rev to a pin that has none', async () => {
    const { fs, deps } = await setup(main());
    const result = await updatePin(fs, 'core', deps);
    expect(result).toEqual({ name: 'core', to: HEAD, branch: 'main', changed: true });
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(
      `# my project\nproject:\n  name: App\nprojects:\n  core:\n    git: https://github.com/acme/proj\n    rev: ${HEAD}\n    path: svc\n`,
    );
  });

  it('changes nothing when already at the head', async () => {
    const text = main(HEAD);
    const { fs, deps } = await setup(text);
    const result = await updatePin(fs, 'core', deps);
    expect(result).toEqual({ name: 'core', from: HEAD, to: HEAD, branch: 'main', changed: false });
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(text);
  });

  it('says why main.yaml cannot be read', async () => {
    const fs = Object.assign(new InMemoryFileSystem(), {
      readFile: () => Promise.reject(new LinkNotFollowedError(MAIN)),
    });
    const fake = github();
    const err = await updatePin(fs, 'core', { fetch: fake.fetch, tokenFor: async () => undefined }).catch((e) => e);
    expect(err).toBeInstanceOf(PinError);
    expect(err.message).toBe(`cannot read ${MAIN}: ${MAIN} is a symbolic link, which ArchCanvas does not follow`);
  });

  it('refuses a name this project does not declare itself', async () => {
    const { fs, deps } = await setup(main(OLD));
    for (const name of ['other', 'toString']) {
      const e = await updatePin(fs, name, deps).catch((x) => x);
      expect(e).toBeInstanceOf(PinError);
      expect([e.kind, e.message]).toEqual([
        'invalid',
        `'${name}' is not declared under projects: in this project's main.yaml`,
      ]);
    }
  });

  it('downloads the new commit', async () => {
    const { fs, deps } = await setup(main(OLD));
    await updatePin(fs, 'core', deps);
    const pin = parsePin('core', { git: 'https://github.com/acme/proj', rev: HEAD, path: 'svc' });
    expect(await fs.exists(`${copyDir(pin)}/archcanvas/main.yaml`)).toBe(true);
  });

  it('download: false writes the new rev and downloads nothing', async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile(MAIN, main(OLD));
    const fake = github();
    const result = await updatePin(fs, 'core', { fetch: fake.fetch, tokenFor: async () => undefined }, { download: false });
    expect(result.changed).toBe(true);
    expect(await fs.readFile(MAIN)).toBe(main(HEAD));
    expect(fake.requests).toEqual([
      'GET https://api.github.com/repos/acme/proj',
      'GET https://api.github.com/repos/acme/proj/commits/main',
    ]);
    expect(await fs.exists('archcanvas/vendor')).toBe(false);
  });

  describe('main.yaml changed by someone else while Update runs', () => {
    const SAVED = `${main(OLD)}nodes: []\n`;

    it('writes nothing and says so', async () => {
      const fs = new InMemoryFileSystem();
      await fs.writeFile(MAIN, main(OLD));
      const fake = github();
      // A save lands while the newest commit is being asked for.
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (String(input instanceof Request ? input.url : input).includes('/commits/')) await fs.writeFile(MAIN, SAVED);
        return fake.fetch(input, init);
      };
      const beforeWrite = vi.fn();
      const e = await updatePin(fs, 'core', { fetch, tokenFor: async () => undefined }, { beforeWrite }).catch((x) => x);
      expect(e).toBeInstanceOf(PinError);
      expect([e.kind, e.message]).toEqual([
        'write-failed',
        'main.yaml changed while Update was running; nothing was written. Try again.',
      ]);
      expect(await fs.readFile(MAIN)).toBe(SAVED);
      expect(beforeWrite).not.toHaveBeenCalled();
      expect(await fs.exists('archcanvas/vendor')).toBe(false);
    });
  });

  describe('beforeWrite', () => {
    it('runs after main.yaml is read again, right before the write', async () => {
      const { fs, deps } = await setup(main(OLD));
      const seen: string[] = [];
      await updatePin(fs, 'core', deps, { beforeWrite: async () => void seen.push(await fs.readFile(MAIN)) });
      expect(seen).toEqual([main(OLD)]);
      expect(await fs.readFile(MAIN)).toBe(main(HEAD));
    });

    it('aborts the update when it throws, with nothing written or downloaded', async () => {
      const { fs, deps } = await setup(main(OLD));
      const stop = new Error('unsaved edits');
      const e = await updatePin(fs, 'core', deps, {
        beforeWrite: () => {
          throw stop;
        },
      }).catch((x) => x);
      expect(e).toBe(stop);
      expect(await fs.readFile(MAIN)).toBe(main(OLD));
      expect(await fs.exists('archcanvas/vendor')).toBe(false);
    });

    it('is not called when the rev is already the head', async () => {
      const { fs, deps } = await setup(main(HEAD));
      const beforeWrite = vi.fn();
      await updatePin(fs, 'core', deps, { beforeWrite });
      expect(beforeWrite).not.toHaveBeenCalled();
    });
  });

  it('a main.yaml that cannot be written is write-failed, not invalid', async () => {
    const { fs, deps } = await setup(main(OLD));
    fs.writeFile = () => Promise.reject(new Error('denied'));
    const e = await updatePin(fs, 'core', deps).catch((x) => x);
    expect(e).toBeInstanceOf(PinError);
    expect(e.kind).toBe('write-failed');
    expect(e.message).toContain('denied');
  });

  describe('a download that fails after main.yaml was written', () => {
    /** HEAD has no `svc` folder, so its download fails after the write. */
    const moved = () =>
      fakeGitHub([
        {
          owner: 'acme',
          repo: 'proj',
          branches: { main: HEAD },
          commits: { [OLD]: FILES, [HEAD]: { 'elsewhere/archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: Svc\n' } },
        },
      ]);

    it('keeps the error kind and says main.yaml moved, and how to go back', async () => {
      const fs = new InMemoryFileSystem();
      await fs.writeFile(MAIN, main(OLD));
      const e = await updatePin(fs, 'core', { fetch: moved().fetch, tokenFor: async () => undefined }).catch((x) => x);
      expect(e).toBeInstanceOf(PinError);
      expect(e.kind).toBe('path-not-found');
      expect(e.message).toBe(
        'https://github.com/acme/proj@bbbbbbb/svc: svc is not a folder in https://github.com/acme/proj at bbbbbbb. ' +
          "main.yaml now pins bbbbbbb; run 'archcanvas update core' again, or restore aaaaaaa.",
      );
      expect(await fs.readFile(MAIN)).toBe(main(HEAD));
    });

    it('leaves out the restore hint when there was no rev', async () => {
      const fs = new InMemoryFileSystem();
      await fs.writeFile(MAIN, main());
      const e = await updatePin(fs, 'core', { fetch: moved().fetch, tokenFor: async () => undefined }).catch((x) => x);
      expect(e.kind).toBe('path-not-found');
      expect(e.message).toMatch(/\. main\.yaml now pins bbbbbbb; run 'archcanvas update core' again\.$/);
    });

    it('is passed through as it is when main.yaml did not change', async () => {
      const fs = new InMemoryFileSystem();
      await fs.writeFile(MAIN, main(HEAD));
      const e = await updatePin(fs, 'core', { fetch: moved().fetch, tokenFor: async () => undefined }).catch((x) => x);
      expect(e.kind).toBe('path-not-found');
      expect(e.message).not.toContain('now pins');
    });
  });
});
