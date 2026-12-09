import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { PinError } from '@/storage/pins/pin';
import { updatePin } from '@/storage/pins/updatePin';
import { copyDir, parsePin } from '@/storage/pins/pin';
import type { EnsureDeps } from '@/storage/pins/ensurePin';
import { fakeGitHub } from '../../../helpers/fakeGitHub';

const OLD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const FILES = { 'svc/.archcanvas/main.yaml': 'project:\n  name: Svc\n' };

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
  await fs.writeFile('.archcanvas/main.yaml', text);
  const fake = github();
  const deps: EnsureDeps = { fetch: fake.fetch, tokenFor: async () => undefined };
  return { fs, deps };
}

describe('updatePin', () => {
  it('moves rev to the default branch head, keeping the file layout', async () => {
    const { fs, deps } = await setup(main(OLD));
    const result = await updatePin(fs, 'core', deps);
    expect(result).toEqual({ name: 'core', from: OLD, to: HEAD, branch: 'main', changed: true });
    expect(await fs.readFile('.archcanvas/main.yaml')).toBe(main(HEAD));
  });

  it('adds rev to a pin that has none', async () => {
    const { fs, deps } = await setup(main());
    const result = await updatePin(fs, 'core', deps);
    expect(result).toEqual({ name: 'core', to: HEAD, branch: 'main', changed: true });
    expect(await fs.readFile('.archcanvas/main.yaml')).toBe(
      `# my project\nproject:\n  name: App\nprojects:\n  core:\n    git: https://github.com/acme/proj\n    rev: ${HEAD}\n    path: svc\n`,
    );
  });

  it('changes nothing when already at the head', async () => {
    const text = main(HEAD);
    const { fs, deps } = await setup(text);
    const result = await updatePin(fs, 'core', deps);
    expect(result).toEqual({ name: 'core', from: HEAD, to: HEAD, branch: 'main', changed: false });
    expect(await fs.readFile('.archcanvas/main.yaml')).toBe(text);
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
    expect(await fs.exists(`${copyDir(pin)}/.archcanvas/main.yaml`)).toBe(true);
  });
});
