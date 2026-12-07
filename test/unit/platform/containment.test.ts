import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync, rmSync, realpathSync, writeFileSync, mkdirSync, symlinkSync, readFileSync, existsSync, lstatSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FileSystem } from '@/platform/fileSystem';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { resolveTauriFsPath } from '@/platform/tauriPath';
import { webPathParts } from '@/platform/webFileSystem';
import { PathEscapeError } from '@/platform/pathGuard';

const ACCEPTED = ['main.yaml', '.archcanvas/x.yaml', 'a/./b.yaml'];
const REFUSED = ['../x', '.archcanvas/../../x', '/etc/x', '\\x', 'C:\\x', 'a\\b.yaml'];

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-contain-')));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const filesystems: [string, () => FileSystem][] = [
  ['InMemoryFileSystem', () => new InMemoryFileSystem()],
  ['NodeFileSystem', () => new NodeFileSystem(tmp)],
];

describe.each(filesystems)('%s containment', (_name, make) => {
  it.each(REFUSED)('refuses %j on every method that takes a path', async (p) => {
    const fs = make();
    await expect(fs.readFile(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.readFileBytes(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.writeFile(p, 'x')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.stat(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.exists(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.listFiles(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.listEntries(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.listFilesRecursive(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.mkdir(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.deleteFile(p)).rejects.toBeInstanceOf(PathEscapeError);
  });

  it.each(ACCEPTED)('accepts %j', async (p) => {
    const fs = make();
    await fs.writeFile(p, 'hello');
    expect(await fs.readFile(p)).toBe('hello');
  });
});

describe('NodeFileSystem escape', () => {
  it('writes nothing outside the root', async () => {
    const fs = new NodeFileSystem(join(tmp, 'root'));
    await expect(fs.writeFile('../outside.txt', 'x')).rejects.toBeInstanceOf(PathEscapeError);
    writeFileSync(join(tmp, 'sibling.txt'), 'keep');
    await expect(fs.readFile('../sibling.txt')).rejects.toBeInstanceOf(PathEscapeError);
  });
});

describe('NodeFileSystem symlinks', () => {
  // tmp/root is the project; tmp/outside holds what a committed symlink could lead to.
  let root: string;
  let outside: string;
  const SECRET = 'db_password: hunter2\n';
  beforeEach(() => {
    root = join(tmp, 'root');
    outside = join(tmp, 'outside');
    mkdirSync(join(root, '.archcanvas'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.yaml'), SECRET);
  });
  const inCanvasDir = (name: string) => join(root, '.archcanvas', name);

  it('refuses a file symlinked to outside the root, on every method', async () => {
    symlinkSync('../../outside/secret.yaml', inCanvasDir('orders.yaml'));
    const fs = new NodeFileSystem(root);
    const p = '.archcanvas/orders.yaml';
    await expect(fs.readFile(p)).rejects.toThrow('Path escapes the project root through a symlink: .archcanvas/orders.yaml');
    await expect(fs.readFile(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.readFileBytes(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.stat(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.exists(p)).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.writeFile(p, 'x')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.deleteFile(p)).rejects.toBeInstanceOf(PathEscapeError);
    expect(readFileSync(join(outside, 'secret.yaml'), 'utf-8')).toBe(SECRET);
    expect(lstatSync(inCanvasDir('orders.yaml')).isSymbolicLink()).toBe(true);
  });

  it('refuses every path under a folder symlinked to outside the root', async () => {
    rmSync(join(root, '.archcanvas'), { recursive: true });
    symlinkSync('../outside', join(root, '.archcanvas'));
    const fs = new NodeFileSystem(root);
    await expect(fs.readFile('.archcanvas/secret.yaml')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.listFiles('.archcanvas')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.listEntries('.archcanvas')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.listFilesRecursive('.archcanvas')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.writeFile('.archcanvas/new/x.yaml', 'x')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.mkdir('.archcanvas/sub')).rejects.toBeInstanceOf(PathEscapeError);
    expect(existsSync(join(outside, 'new'))).toBe(false);
    expect(existsSync(join(outside, 'sub'))).toBe(false);
  });

  it('refuses writing through dangling symlinks that would lead outside the root', async () => {
    symlinkSync('../../outside/later.yaml', inCanvasDir('later.yaml'));
    symlinkSync('hop.yaml', inCanvasDir('chain.yaml'));
    symlinkSync('../../outside/chained.yaml', inCanvasDir('hop.yaml'));
    const fs = new NodeFileSystem(root);
    await expect(fs.writeFile('.archcanvas/later.yaml', 'x')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(fs.writeFile('.archcanvas/chain.yaml', 'x')).rejects.toBeInstanceOf(PathEscapeError);
    expect(existsSync(join(outside, 'later.yaml'))).toBe(false);
    expect(existsSync(join(outside, 'chained.yaml'))).toBe(false);
  });

  it('resolves `..` in a dangling target from where a symlinked folder really leads', async () => {
    // The OS follows `out` first and then steps up from there: the write would land in tmp/outside.
    mkdirSync(join(outside, 'a', 'b'), { recursive: true });
    symlinkSync('../../outside/a/b', inCanvasDir('out'));
    symlinkSync('out/../../planted.yaml', inCanvasDir('w.yaml'));
    // The mirror: `in` stays inside, so its `..` lands inside too, at root/landed.yaml.
    mkdirSync(join(root, 'x', 'y', 'z'), { recursive: true });
    symlinkSync('../x/y/z', inCanvasDir('in'));
    symlinkSync('in/../../landed.yaml', inCanvasDir('v.yaml'));
    const fs = new NodeFileSystem(root);
    await expect(fs.writeFile('.archcanvas/w.yaml', 'x')).rejects.toBeInstanceOf(PathEscapeError);
    expect(existsSync(join(outside, 'planted.yaml'))).toBe(false);
    await fs.writeFile('.archcanvas/v.yaml', 'y');
    expect(readFileSync(join(root, 'x', 'landed.yaml'), 'utf-8')).toBe('y');
  });

  it('refuses a chain whose real path inside the root is longer than the OS path limit', async () => {
    // 17 nested 250-character folders go past PATH_MAX on macOS (1024) and Linux (4096). The OS
    // still follows the chain link by link to the outside, so "path too long" can't mean "inside".
    // Built with relative `cd` steps, so no long path is ever passed in, and removed with `rm -rf`.
    const LEVELS = 17;
    const level = (i: number) => String(i).padStart(2, '0') + 'x'.repeat(248);
    const lines = ['set -e', `mkdir ${level(0)}`];
    for (let i = 0; i < LEVELS - 1; i++) {
      const target = i === LEVELS - 2 ? `${level(LEVELS - 1)}/esc/secret.yaml` : `${level(i + 1)}/k${i + 1}`;
      lines.push(`cd ${level(i)} && mkdir ${level(i + 1)} && ln -s ${target} k${i}`);
    }
    lines.push(`cd ${level(LEVELS - 1)} && ln -s '${outside}' esc`);
    mkdirSync(join(root, 'deep'));
    try {
      const made = spawnSync('/bin/sh', ['-c', lines.join('\n')], { cwd: join(root, 'deep'), encoding: 'utf-8' });
      expect(made.status, made.stderr).toBe(0);
      symlinkSync(`../deep/${level(0)}/k0`, inCanvasDir('orders.yaml'));
      expect(readFileSync(inCanvasDir('orders.yaml'), 'utf-8')).toBe(SECRET);
      const fs = new NodeFileSystem(root);
      await expect(fs.readFile('.archcanvas/orders.yaml')).rejects.toBeInstanceOf(PathEscapeError);
      await expect(fs.exists('.archcanvas/orders.yaml')).rejects.toBeInstanceOf(PathEscapeError);
      await expect(fs.writeFile('.archcanvas/orders.yaml', 'x')).rejects.toBeInstanceOf(PathEscapeError);
      expect(readFileSync(join(outside, 'secret.yaml'), 'utf-8')).toBe(SECRET);
    } finally {
      spawnSync('rm', ['-rf', 'deep'], { cwd: root });
    }
  });

  it('gives the same answer whatever exists outside, so nothing about it shows', async () => {
    writeFileSync(join(outside, 'plain-file'), 'f');
    symlinkSync('../../outside/plain-file/x.yaml', inCanvasDir('under-a-file.yaml'));
    symlinkSync('../../outside/nothing-here/x.yaml', inCanvasDir('under-nothing.yaml'));
    const fs = new NodeFileSystem(root);
    for (const p of ['.archcanvas/under-a-file.yaml', '.archcanvas/under-nothing.yaml']) {
      await expect(fs.readFile(p)).rejects.toThrow(`Path escapes the project root through a symlink: ${p}`);
      await expect(fs.exists(p)).rejects.toBeInstanceOf(PathEscapeError);
    }
  });

  it('leaves errors inside the root to the file operation itself', async () => {
    writeFileSync(join(root, 'README.md'), 'r');
    const fs = new NodeFileSystem(root);
    await expect(fs.readFile('README.md/x')).rejects.toMatchObject({ code: 'ENOTDIR', syscall: 'open' });
    await expect(fs.writeFile('README.md/x', 'x')).rejects.toMatchObject({ code: 'EEXIST', syscall: 'mkdir' });
    expect(await fs.exists('README.md/x')).toBe(false);
  });

  it('does not keep a root location from before the root existed', async () => {
    const later = join(tmp, 'later');
    const fs = new NodeFileSystem(later);
    expect(await fs.exists('main.yaml')).toBe(false);
    writeFileSync(join(root, 'main.yaml'), 'm');
    symlinkSync('root', later);
    expect(await fs.readFile('main.yaml')).toBe('m');
  });

  it('follows symlinks that stay inside the root, and deletes a link rather than its target', async () => {
    writeFileSync(inCanvasDir('real.yaml'), 'nodes: []\n');
    symlinkSync('real.yaml', inCanvasDir('alias.yaml'));
    mkdirSync(join(root, 'shared'));
    symlinkSync('../shared', inCanvasDir('shared'));
    symlinkSync('fresh.yaml', inCanvasDir('pending.yaml'));
    const fs = new NodeFileSystem(root);
    expect(await fs.readFile('.archcanvas/alias.yaml')).toBe('nodes: []\n');
    expect(await fs.exists('.archcanvas/alias.yaml')).toBe(true);
    await fs.writeFile('.archcanvas/shared/x.yaml', 'x');
    expect(readFileSync(join(root, 'shared', 'x.yaml'), 'utf-8')).toBe('x');
    await fs.writeFile('.archcanvas/pending.yaml', 'y');
    expect(readFileSync(inCanvasDir('fresh.yaml'), 'utf-8')).toBe('y');
    await fs.deleteFile('.archcanvas/alias.yaml');
    expect(existsSync(inCanvasDir('alias.yaml'))).toBe(false);
    expect(readFileSync(inCanvasDir('real.yaml'), 'utf-8')).toBe('nodes: []\n');
  });

  it('works when the root itself is reached through a symlink', async () => {
    writeFileSync(join(root, 'main.yaml'), 'm');
    symlinkSync('root', join(tmp, 'root-link'));
    symlinkSync('../../outside/secret.yaml', inCanvasDir('orders.yaml'));
    const fs = new NodeFileSystem(join(tmp, 'root-link'));
    expect(await fs.readFile('main.yaml')).toBe('m');
    await fs.writeFile('.archcanvas/new.yaml', 'n');
    expect(readFileSync(inCanvasDir('new.yaml'), 'utf-8')).toBe('n');
    await expect(fs.readFile('.archcanvas/orders.yaml')).rejects.toBeInstanceOf(PathEscapeError);
  });

  it('treats a symlink loop as unreadable, not as an escape', async () => {
    symlinkSync('b.yaml', inCanvasDir('a.yaml'));
    symlinkSync('a.yaml', inCanvasDir('b.yaml'));
    const fs = new NodeFileSystem(root);
    expect(await fs.exists('.archcanvas/a.yaml')).toBe(false);
    await expect(fs.readFile('.archcanvas/a.yaml')).rejects.toMatchObject({ code: 'ELOOP' });
  });

  it('creates a root that does not exist yet when writing into it', async () => {
    const fs = new NodeFileSystem(join(tmp, 'fresh', 'project'));
    expect(await fs.exists('.archcanvas/main.yaml')).toBe(false);
    await fs.writeFile('.archcanvas/main.yaml', 'x');
    expect(readFileSync(join(tmp, 'fresh', 'project', '.archcanvas', 'main.yaml'), 'utf-8')).toBe('x');
  });
});

describe('TauriFileSystem path mapping', () => {
  const root = '/Users/me/proj';
  it.each(REFUSED)('refuses %j', (p) => {
    expect(() => resolveTauriFsPath(root, p)).toThrow(PathEscapeError);
  });
  it('refuses an absolute path even inside the root', () => {
    expect(() => resolveTauriFsPath(root, `${root}/main.yaml`)).toThrow(PathEscapeError);
  });
  it.each([
    ['main.yaml', `${root}/main.yaml`],
    ['.archcanvas/x.yaml', `${root}/.archcanvas/x.yaml`],
    ['a/./b.yaml', `${root}/a/b.yaml`],
  ])('maps %j', (p, expected) => {
    expect(resolveTauriFsPath(root, p)).toBe(expected);
  });
});

describe('WebFileSystem path mapping', () => {
  it.each(REFUSED)('refuses %j', (p) => {
    expect(() => webPathParts(p)).toThrow(PathEscapeError);
  });
  it.each([
    ['main.yaml', ['main.yaml']],
    ['.archcanvas/x.yaml', ['.archcanvas', 'x.yaml']],
    ['a/./b.yaml', ['a', 'b.yaml']],
    ['.', []],
  ])('maps %j', (p, expected) => {
    expect(webPathParts(p)).toEqual(expected);
  });
});
