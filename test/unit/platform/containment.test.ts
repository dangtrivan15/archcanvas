import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync, rmSync, realpathSync, writeFileSync, mkdirSync, symlinkSync, readFileSync, existsSync, lstatSync, chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FileSystem } from '@/platform/fileSystem';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { webPathParts } from '@/platform/webFileSystem';
import { LinkNotFollowedError, PathEscapeError } from '@/platform/pathGuard';

/** Whether the temp folder's file system ignores case, as macOS's does by default. */
const CASE_INSENSITIVE = tmpdir() !== tmpdir().toUpperCase() && existsSync(tmpdir().toUpperCase());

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

describe('NodeFileSystem symbolic links', () => {
  // tmp/root is the project; tmp/outside holds what a committed link could lead to.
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
  const notFollowed = (link: string) =>
    expect.objectContaining({ name: 'LinkNotFollowedError', code: 'ENOENT', link, message: `${link} is a symbolic link, which ArchCanvas does not follow` });

  it('treats a file linked to outside the root as missing, on every method', async () => {
    symlinkSync('../../outside/secret.yaml', inCanvasDir('orders.yaml'));
    const fs = new NodeFileSystem(root);
    const p = '.archcanvas/orders.yaml';
    await expect(fs.readFile(p)).rejects.toEqual(notFollowed(p));
    await expect(fs.readFile(p)).rejects.toBeInstanceOf(LinkNotFollowedError);
    await expect(fs.readFileBytes(p)).rejects.toEqual(notFollowed(p));
    await expect(fs.stat(p)).rejects.toEqual(notFollowed(p));
    expect(await fs.exists(p)).toBe(false);
    await expect(fs.writeFile(p, 'x')).rejects.toEqual(notFollowed(p));
    await expect(fs.deleteFile(p)).rejects.toEqual(notFollowed(p));
    expect(readFileSync(join(outside, 'secret.yaml'), 'utf-8')).toBe(SECRET);
    expect(lstatSync(inCanvasDir('orders.yaml')).isSymbolicLink()).toBe(true);
  });

  it('treats a link that stays inside the root as missing too, and never writes or deletes through it', async () => {
    writeFileSync(inCanvasDir('real.yaml'), 'nodes: []\n');
    symlinkSync('real.yaml', inCanvasDir('alias.yaml'));
    const fs = new NodeFileSystem(root);
    const p = '.archcanvas/alias.yaml';
    await expect(fs.readFile(p)).rejects.toEqual(notFollowed(p));
    expect(await fs.exists(p)).toBe(false);
    await expect(fs.writeFile(p, 'changed')).rejects.toEqual(notFollowed(p));
    await expect(fs.deleteFile(p)).rejects.toEqual(notFollowed(p));
    expect(readFileSync(inCanvasDir('real.yaml'), 'utf-8')).toBe('nodes: []\n');
    expect(lstatSync(inCanvasDir('alias.yaml')).isSymbolicLink()).toBe(true);
    expect(await fs.readFile('.archcanvas/real.yaml')).toBe('nodes: []\n');
  });

  it('treats every path under a linked folder as missing, wherever the folder leads', async () => {
    rmSync(join(root, '.archcanvas'), { recursive: true });
    symlinkSync('../outside', join(root, '.archcanvas'));
    mkdirSync(join(root, 'shared'));
    symlinkSync('shared', join(root, 'docs'));
    const fs = new NodeFileSystem(root);
    await expect(fs.readFile('.archcanvas/secret.yaml')).rejects.toEqual(notFollowed('.archcanvas'));
    expect(await fs.exists('.archcanvas/secret.yaml')).toBe(false);
    await expect(fs.listFiles('.archcanvas')).rejects.toEqual(notFollowed('.archcanvas'));
    await expect(fs.listEntries('.archcanvas')).rejects.toEqual(notFollowed('.archcanvas'));
    await expect(fs.listFilesRecursive('.archcanvas')).rejects.toEqual(notFollowed('.archcanvas'));
    await expect(fs.writeFile('.archcanvas/new/x.yaml', 'x')).rejects.toEqual(notFollowed('.archcanvas'));
    await expect(fs.mkdir('.archcanvas/sub')).rejects.toEqual(notFollowed('.archcanvas'));
    await expect(fs.writeFile('docs/x.md', 'x')).rejects.toEqual(notFollowed('docs'));
    expect(existsSync(join(outside, 'new'))).toBe(false);
    expect(existsSync(join(outside, 'sub'))).toBe(false);
    expect(existsSync(join(root, 'shared', 'x.md'))).toBe(false);
  });

  it('creates nothing through a dangling link, wherever it would lead', async () => {
    symlinkSync('../../outside/later.yaml', inCanvasDir('later.yaml'));
    symlinkSync('hop.yaml', inCanvasDir('chain.yaml'));
    symlinkSync('../../outside/chained.yaml', inCanvasDir('hop.yaml'));
    symlinkSync('fresh.yaml', inCanvasDir('pending.yaml'));
    const fs = new NodeFileSystem(root);
    for (const name of ['later.yaml', 'chain.yaml', 'pending.yaml']) {
      await expect(fs.writeFile(`.archcanvas/${name}`, 'x')).rejects.toEqual(notFollowed(`.archcanvas/${name}`));
    }
    expect(existsSync(join(outside, 'later.yaml'))).toBe(false);
    expect(existsSync(join(outside, 'chained.yaml'))).toBe(false);
    expect(existsSync(inCanvasDir('fresh.yaml'))).toBe(false);
  });

  it('gives the same answer whatever the link leads to, so nothing about the outside shows', async () => {
    writeFileSync(join(outside, 'plain-file'), 'f');
    symlinkSync('../../outside/plain-file/x.yaml', inCanvasDir('under-a-file.yaml'));
    symlinkSync('../../outside/nothing-here/x.yaml', inCanvasDir('under-nothing.yaml'));
    symlinkSync('b.yaml', inCanvasDir('a.yaml'));
    symlinkSync('a.yaml', inCanvasDir('b.yaml'));
    const fs = new NodeFileSystem(root);
    for (const name of ['under-a-file.yaml', 'under-nothing.yaml', 'a.yaml']) {
      const p = `.archcanvas/${name}`;
      await expect(fs.readFile(p)).rejects.toEqual(notFollowed(p));
      expect(await fs.exists(p)).toBe(false);
    }
  });

  it('leaves links out of every listing and does not descend into a linked folder', async () => {
    writeFileSync(inCanvasDir('real.yaml'), 'r');
    symlinkSync('real.yaml', inCanvasDir('alias.yaml'));
    mkdirSync(join(root, 'shared'));
    writeFileSync(join(root, 'shared', 'inner.yaml'), 'i');
    symlinkSync('../shared', inCanvasDir('shared'));
    const fs = new NodeFileSystem(root);
    expect(await fs.listEntries('.archcanvas')).toEqual([{ name: 'real.yaml', type: 'file' }]);
    expect(await fs.listFiles('.archcanvas')).toEqual(['real.yaml']);
    expect(await fs.listFilesRecursive('.archcanvas')).toEqual(['.archcanvas/real.yaml']);
    expect(await fs.listFilesRecursive('.')).toEqual(['.archcanvas/real.yaml', 'shared/inner.yaml']);
  });

  it('records each link it met, by its path from the root, once and in order', async () => {
    symlinkSync('../../outside/secret.yaml', inCanvasDir('orders.yaml'));
    writeFileSync(inCanvasDir('real.yaml'), 'r');
    symlinkSync('real.yaml', inCanvasDir('alias.yaml'));
    mkdirSync(join(root, 'skipped'));
    symlinkSync('../real.yaml', join(root, 'skipped', 'link.yaml'));
    mkdirSync(join(root, 'untouched'));
    symlinkSync('../real.yaml', join(root, 'untouched', 'link.yaml'));
    symlinkSync('shared', join(root, 'docs'));
    const fs = new NodeFileSystem(root);
    expect(fs.skippedLinks()).toEqual([]);
    expect(await fs.exists('.archcanvas/orders.yaml')).toBe(false);
    await fs.readFile('.archcanvas/orders.yaml').catch(() => {});
    await fs.writeFile('docs/a/b.md', 'x').catch(() => {});
    await fs.listFiles('.archcanvas');
    await fs.listFilesRecursive('.', ['skipped', 'untouched']);
    expect(fs.skippedLinks()).toEqual(['.archcanvas/alias.yaml', '.archcanvas/orders.yaml', 'docs']);
  });

  it('lists a folder whose links have names the path guard would refuse', async () => {
    writeFileSync(inCanvasDir('real.yaml'), 'r');
    symlinkSync('real.yaml', inCanvasDir('old\\notes.yaml'));
    symlinkSync('../real.yaml', join(root, 'C:x.yaml'));
    const fs = new NodeFileSystem(root);
    expect(await fs.listFiles('.archcanvas')).toEqual(['real.yaml']);
    expect(await fs.listEntries('.archcanvas')).toEqual([{ name: 'real.yaml', type: 'file' }]);
    expect(await fs.listFilesRecursive('.')).toEqual(['.archcanvas/real.yaml']);
    expect(fs.skippedLinks()).toEqual(['.archcanvas/old\\notes.yaml', 'C:x.yaml']);
  });

  it('records a link a listing skips only when it is a YAML file, the only kind listings are read for', async () => {
    writeFileSync(inCanvasDir('real.yaml'), 'r');
    symlinkSync('real.yaml', inCanvasDir('linked.yaml'));
    symlinkSync('real.yaml', inCanvasDir('linked.yml'));
    symlinkSync('real.yaml', inCanvasDir('README.md'));
    mkdirSync(join(root, 'shared'));
    symlinkSync('../shared', inCanvasDir('layout'));
    const fs = new NodeFileSystem(root);
    await fs.listFilesRecursive('.archcanvas');
    expect(fs.skippedLinks()).toEqual(['.archcanvas/linked.yaml', '.archcanvas/linked.yml']);
    expect(await fs.exists('.archcanvas/README.md')).toBe(false);
    expect(fs.skippedLinks()).toEqual(['.archcanvas/README.md', '.archcanvas/linked.yaml', '.archcanvas/linked.yml']);
  });

  it('records one link once, by its name on disk, however a path spells it', async () => {
    writeFileSync(inCanvasDir('real.yaml'), 'r');
    symlinkSync('real.yaml', inCanvasDir('Orders.yaml'));
    const fs = new NodeFileSystem(root);
    const caseInsensitive = existsSync(join(root, '.ARCHCANVAS', 'orders.yaml'));
    await fs.listFiles('.archcanvas');
    await expect(fs.readFile('.archcanvas/Orders.yaml')).rejects.toEqual(notFollowed('.archcanvas/Orders.yaml'));
    if (caseInsensitive) {
      await expect(fs.readFile('.ARCHCANVAS/orders.yaml')).rejects.toEqual(notFollowed('.archcanvas/Orders.yaml'));
    }
    expect(fs.skippedLinks()).toEqual(['.archcanvas/Orders.yaml']);
  });

  it.skipIf(!CASE_INSENSITIVE)('spells a link a listing skips as its folders are spelled on disk', async () => {
    const cased = join(tmp, 'cased');
    mkdirSync(join(cased, '.ArchCanvas'), { recursive: true });
    writeFileSync(join(cased, '.ArchCanvas', 'real.yaml'), 'r');
    symlinkSync('real.yaml', join(cased, '.ArchCanvas', 'orders.yaml'));
    const fs = new NodeFileSystem(cased);
    expect(await fs.listFiles('.archcanvas')).toEqual(['real.yaml']);
    expect(await fs.exists('.archcanvas/orders.yaml')).toBe(false);
    expect(fs.skippedLinks()).toEqual(['.ArchCanvas/orders.yaml']);
  });

  it('works when the root itself is reached through a link', async () => {
    writeFileSync(join(root, 'main.yaml'), 'm');
    symlinkSync('root', join(tmp, 'root-link'));
    symlinkSync('../../outside/secret.yaml', inCanvasDir('orders.yaml'));
    const fs = new NodeFileSystem(join(tmp, 'root-link'));
    expect(await fs.readFile('main.yaml')).toBe('m');
    await fs.writeFile('.archcanvas/new.yaml', 'n');
    expect(readFileSync(inCanvasDir('new.yaml'), 'utf-8')).toBe('n');
    expect(await fs.listFiles('.archcanvas')).toEqual(['new.yaml']);
    await expect(fs.readFile('.archcanvas/orders.yaml')).rejects.toEqual(notFollowed('.archcanvas/orders.yaml'));
  });

  it('opens a root that becomes a link after the file system was made', async () => {
    const later = join(tmp, 'later');
    const fs = new NodeFileSystem(later);
    expect(await fs.exists('main.yaml')).toBe(false);
    writeFileSync(join(root, 'main.yaml'), 'm');
    symlinkSync('root', later);
    expect(await fs.readFile('main.yaml')).toBe('m');
  });

  it.skipIf(process.getuid?.() === 0)('leaves a folder without search permission to the file operation', async () => {
    const locked = join(root, 'locked');
    mkdirSync(locked);
    writeFileSync(join(locked, 'x.yaml'), 'x');
    chmodSync(locked, 0o000);
    try {
      const fs = new NodeFileSystem(root);
      await expect(fs.readFile('locked/x.yaml')).rejects.toMatchObject({ code: 'EACCES', syscall: 'open' });
      expect(await fs.exists('locked/x.yaml')).toBe(false);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it('leaves a file name longer than any file system allows to the file operation', async () => {
    const fs = new NodeFileSystem(root);
    const p = `.archcanvas/${'n'.repeat(300)}.yaml`;
    await expect(fs.readFile(p)).rejects.toMatchObject({ code: 'ENAMETOOLONG', syscall: 'open' });
    expect(await fs.exists(p)).toBe(false);
  });

  it('leaves errors inside the root to the file operation itself', async () => {
    writeFileSync(join(root, 'README.md'), 'r');
    const fs = new NodeFileSystem(root);
    await expect(fs.readFile('README.md/x')).rejects.toMatchObject({ code: 'ENOTDIR', syscall: 'open' });
    await expect(fs.writeFile('README.md/x', 'x')).rejects.toMatchObject({ code: 'EEXIST', syscall: 'mkdir' });
    expect(await fs.exists('README.md/x')).toBe(false);
  });

  it('creates a root that does not exist yet when writing into it', async () => {
    const fs = new NodeFileSystem(join(tmp, 'fresh', 'project'));
    expect(await fs.exists('.archcanvas/main.yaml')).toBe(false);
    await fs.writeFile('.archcanvas/main.yaml', 'x');
    expect(readFileSync(join(tmp, 'fresh', 'project', '.archcanvas', 'main.yaml'), 'utf-8')).toBe('x');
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
