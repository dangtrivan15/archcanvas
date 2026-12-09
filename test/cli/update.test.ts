import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src-cli/run';
import { cliIo } from '../helpers/fixturePins';
import { fakeGitHub } from '../helpers/fakeGitHub';

const OLD = '3f2a9c1' + 'a'.repeat(33);
const HEAD = '8b0d2e4' + 'b'.repeat(33);
const FILES = { 'svc/.archcanvas/main.yaml': 'project:\n  name: Svc\n' };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(rev?: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-update-')));
  dirs.push(root);
  mkdirSync(join(root, '.archcanvas'));
  writeFileSync(
    join(root, '.archcanvas/main.yaml'),
    `project:\n  name: App\nprojects:\n  core:\n    git: https://github.com/acme/proj\n${rev ? `    rev: ${rev}\n` : ''}    path: svc\n`,
  );
  return root;
}

const io = (root: string) =>
  cliIo(
    root,
    fakeGitHub([{ owner: 'acme', repo: 'proj', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }]),
  );

describe('archcanvas update', () => {
  it('prints the move and exits 0', async () => {
    const root = project(OLD);
    const i = io(root);
    expect(await run(['update', 'core', '--root', root], i)).toBe(0);
    expect(i.out.join('')).toBe('core: 3f2a9c1 → 8b0d2e4 (main)\n');
    expect(readFileSync(join(root, '.archcanvas/main.yaml'), 'utf8')).toContain(`rev: ${HEAD}`);
  });

  it('says so when already at the latest commit', async () => {
    const root = project(HEAD);
    const i = io(root);
    expect(await run(['update', 'core', '--root', root], i)).toBe(0);
    expect(i.out.join('')).toBe('core is already at the latest commit on main (8b0d2e4)\n');
  });

  it('says it pinned when there was no rev', async () => {
    const root = project();
    const i = io(root);
    expect(await run(['update', 'core', '--root', root], i)).toBe(0);
    expect(i.out.join('')).toBe('core: pinned to 8b0d2e4 (main)\n');
  });

  it('--json returns the UpdateResult', async () => {
    const root = project(OLD);
    const i = io(root);
    expect(await run(['update', 'core', '--json', '--root', root], i)).toBe(0);
    expect(JSON.parse(i.out.join('')).result).toEqual({ name: 'core', from: OLD, to: HEAD, branch: 'main', changed: true });
  });

  it('unknown name: exit 2 pin-invalid', async () => {
    const root = project(OLD);
    const i = io(root);
    expect(await run(['update', 'nope', '--json', '--root', root], i)).toBe(2);
    expect(JSON.parse(i.out.join('')).error.code).toBe('pin-invalid');
  });

  it('an unreachable repository: exit 2 pin-unreachable', async () => {
    const root = project(OLD);
    const i = cliIo(root, fakeGitHub([]));
    expect(await run(['update', 'core', '--json', '--root', root], i)).toBe(2);
    expect(JSON.parse(i.out.join('')).error.code).toBe('pin-unreachable');
  });

  it('a rate limit names where the CLI looks for a token', async () => {
    const root = project(OLD);
    const i = cliIo(root, fakeGitHub([], { rateLimited: true }));
    expect(await run(['update', 'core', '--json', '--root', root], i)).toBe(2);
    expect(JSON.parse(i.out.join('')).error.message).toContain('GH_TOKEN');
  });
});
