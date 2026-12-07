import { readFile, writeFile, readdir, stat, mkdir, unlink, realpath, lstat, readlink } from 'node:fs/promises';
import { resolve, basename, dirname, join, relative, isAbsolute, sep } from 'node:path';
import type { FileSystem } from './fileSystem';
import { normalizeInsideRoot, PathEscapeError } from './pathGuard';

/** How many dangling symlinks one path may pass through, matching the usual OS limit. */
const MAX_LINK_HOPS = 40;

function isInside(root: string, full: string): boolean {
  const rel = relative(root, full);
  return !(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel));
}

function hasCode(err: unknown, code: string): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === code;
}

/**
 * Where `abs` really is on disk, with every symlink along it resolved. Missing trailing
 * segments are kept as given, and a dangling symlink is followed to where it would lead,
 * so a write through it is checked against the file it would create.
 */
async function physicalPath(abs: string, hops = 0): Promise<string> {
  try {
    return await realpath(abs);
  } catch (err) {
    if (!hasCode(err, 'ENOENT')) throw err;
  }
  const parent = dirname(abs);
  if (parent === abs) return abs;
  const here = join(await physicalPath(parent, hops), basename(abs));
  let target: string | null = null;
  try {
    if ((await lstat(here)).isSymbolicLink()) target = await readlink(here);
  } catch (err) {
    if (!hasCode(err, 'ENOENT')) throw err;
  }
  if (target === null) return here;
  if (hops >= MAX_LINK_HOPS) {
    throw Object.assign(new Error(`Too many symlinks: ${abs}`), { code: 'ELOOP' });
  }
  return physicalPath(resolve(dirname(here), target), hops + 1);
}

export class NodeFileSystem implements FileSystem {
  private rootPath: string;
  private realRoot: string | null = null;

  constructor(root: string) {
    this.rootPath = resolve(root);
  }

  getName(): string {
    return basename(this.rootPath);
  }

  getPath(): string {
    return this.rootPath;
  }

  /**
   * The absolute path for `path`, refused when it leaves the root by name or when its real
   * location (symlinks resolved) is outside the root's. Callers do I/O on the returned path,
   * not the real one, so deleting a symlink removes the link and never its target.
   */
  private async resolvePath(path: string): Promise<string> {
    const full = resolve(this.rootPath, normalizeInsideRoot(path));
    // Second line of defence, e.g. against a path the guard would let through.
    if (!isInside(this.rootPath, full)) throw new PathEscapeError(path);
    this.realRoot ??= await physicalPath(this.rootPath);
    if (!isInside(this.realRoot, await physicalPath(full))) throw new PathEscapeError(path, 'symlink');
    return full;
  }

  async readFile(path: string): Promise<string> {
    return readFile(await this.resolvePath(path), 'utf-8');
  }

  async readFileBytes(path: string): Promise<Uint8Array> {
    const buf = await readFile(await this.resolvePath(path));
    return new Uint8Array(buf);
  }

  async stat(path: string): Promise<{ type: 'file' | 'directory'; size: number; mtimeMs: number }> {
    const s = await stat(await this.resolvePath(path));
    return {
      type: s.isDirectory() ? 'directory' : 'file',
      size: s.size,
      mtimeMs: s.mtimeMs,
    };
  }

  async writeFile(path: string, content: string): Promise<void> {
    const fullPath = await this.resolvePath(path);
    const dir = resolve(fullPath, '..');
    await mkdir(dir, { recursive: true });
    await writeFile(fullPath, content, 'utf-8');
  }

  async listFiles(path: string): Promise<string[]> {
    const fullPath = await this.resolvePath(path);
    const entries = await readdir(fullPath, { withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => e.name);
  }

  async exists(path: string): Promise<boolean> {
    try {
      await stat(await this.resolvePath(path));
      return true;
    } catch (err) {
      if (err instanceof PathEscapeError) throw err;
      return false;
    }
  }

  async mkdir(path: string): Promise<void> {
    await mkdir(await this.resolvePath(path), { recursive: true });
  }

  async deleteFile(path: string): Promise<void> {
    await unlink(await this.resolvePath(path));
  }

  async listEntries(path: string): Promise<{ name: string; type: 'file' | 'directory' }[]> {
    const full = await this.resolvePath(path === '.' ? '' : path);
    const entries = await readdir(full, { withFileTypes: true });
    return entries.map((e) => ({
      name: e.name,
      type: e.isDirectory() ? 'directory' as const : 'file' as const,
    }));
  }

  async listFilesRecursive(path: string, ignore: string[] = []): Promise<string[]> {
    const full = await this.resolvePath(path === '.' ? '' : path);
    const ignoreSet = new Set(ignore);
    const results: string[] = [];

    async function walk(dir: string, rel: string) {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const e of entries) {
        if (ignoreSet.has(e.name)) continue;
        const entryRel = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          await walk(`${dir}/${e.name}`, entryRel);
        } else if (e.isFile()) {
          results.push(entryRel);
        }
      }
    }

    await walk(full, path === '.' || path === '' ? '' : path);
    return results.sort();
  }
}
