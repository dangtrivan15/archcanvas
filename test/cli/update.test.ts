import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src-cli/run';
import { cliIo } from '../helpers/fixturePins';
import { fakeGitHub } from '../helpers/fakeGitHub';

const OLD = '3f2a9c1' + 'a'.repeat(33);
const HEAD = '8b0d2e4' + 'b'.repeat(33);
const FILES = { 'svc/archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: Svc\n' };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function project(rev?: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-update-')));
  dirs.push(root);
  mkdirSync(join(root, 'archcanvas'));
  writeProjectFile(
    join(root, 'archcanvas/main.yaml'),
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
  it('a rate limit after main.yaml was rewritten keeps the token advice next to the problem', async () => {
    const root = project(OLD);
    const fake = fakeGitHub([{ owner: 'acme', repo: 'proj', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: FILES } }]);
    // The commit lookup succeeds; the download that follows the write hits the limit.
    const limitedTrees = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).includes('/git/trees/')
        ? new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '0' } })
        : fake.fetch(input, init)) as typeof fetch;
    const i = { ...cliIo(root, fake), fetch: limitedTrees };
    expect(await run(['update', 'core', '--root', root], i)).toBe(2);
    expect(i.err.join('')).toContain(
      "GitHub rate limit reached; try again after later, or add a token (the CLI reads a token from GH_TOKEN, GITHUB_TOKEN or `gh auth token`). main.yaml now pins 8b0d2e4; run 'archcanvas update core' again, or restore 3f2a9c1.",
    );
    expect(readFileSync(join(root, 'archcanvas/main.yaml'), 'utf8')).toContain(`rev: ${HEAD}`);
  });

  it('prints the move and exits 0', async () => {
    const root = project(OLD);
    const i = io(root);
    expect(await run(['update', 'core', '--root', root], i)).toBe(0);
    expect(i.out.join('')).toBe('core: 3f2a9c1 → 8b0d2e4 (main)\n');
    expect(readFileSync(join(root, 'archcanvas/main.yaml'), 'utf8')).toContain(`rev: ${HEAD}`);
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

  it('a download that fails after main.yaml was written says the pin moved, and how to go back', async () => {
    const root = project(OLD);
    const moved = { 'elsewhere/archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: Svc\n' };
    const i = cliIo(
      root,
      fakeGitHub([{ owner: 'acme', repo: 'proj', branches: { main: HEAD }, commits: { [OLD]: FILES, [HEAD]: moved } }]),
    );
    expect(await run(['update', 'core', '--json', '--root', root], i)).toBe(2);
    const { error } = JSON.parse(i.out.join(''));
    expect(error.code).toBe('pin-unreachable');
    expect(error.message).toMatch(/main\.yaml now pins 8b0d2e4; run 'archcanvas update core' again, or restore 3f2a9c1\.$/);
    expect(readFileSync(join(root, 'archcanvas/main.yaml'), 'utf8')).toContain(`rev: ${HEAD}`);
  });

  // Root ignores file modes, so a read-only folder can only be shown to another user.
  it.skipIf(process.getuid?.() === 0)('a main.yaml that cannot be written: exit 2 pin-unreachable', async () => {
    const root = project(OLD);
    const i = io(root);
    chmodSync(join(root, 'archcanvas'), 0o555);
    try {
      expect(await run(['update', 'core', '--json', '--root', root], i)).toBe(2);
    } finally {
      chmodSync(join(root, 'archcanvas'), 0o755);
    }
    const { error } = JSON.parse(i.out.join(''));
    expect(error.code).toBe('pin-unreachable');
    expect(error.message).toContain('could not write archcanvas/main.yaml');
    expect(readFileSync(join(root, 'archcanvas/main.yaml'), 'utf8')).toContain(`rev: ${OLD}`);
  });

  it('a rate limit names where the CLI looks for a token', async () => {
    const root = project(OLD);
    const i = cliIo(root, fakeGitHub([], { rateLimited: true }));
    expect(await run(['update', 'core', '--json', '--root', root], i)).toBe(2);
    expect(JSON.parse(i.out.join('')).error.message).toContain('GH_TOKEN');
  });
});
