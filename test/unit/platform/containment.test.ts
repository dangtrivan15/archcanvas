import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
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
