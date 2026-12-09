import { readFile, writeFile, readdir, stat, mkdir, unlink, realpath, lstat, readlink, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve, basename, dirname, join, parse, relative, isAbsolute, sep } from 'node:path';
import type { FileSystem } from './fileSystem';
import { normalizeInsideRoot, PathEscapeError } from './pathGuard';

/** Symlinks one path may pass through: Linux's limit (macOS stops at 32, so the OS gives up first). */
const MAX_LINK_HOPS = 40;

function isInside(root: string, full: string): boolean {
  const rel = relative(root, full);
  return !(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel));
}

function hasCode(err: unknown, code: string): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === code;
}

/**
 * The real location of a root that may not exist yet: the nearest existing folder's real
 * path plus the missing names. Any other error is thrown, so an unreadable root is never
 * trusted as given.
 */
async function realRootOf(root: string): Promise<{ path: string; exists: boolean }> {
  try {
    return { path: await realpath(root), exists: true };
  } catch (err) {
    if (!hasCode(err, 'ENOENT') || dirname(root) === root) throw err;
  }
  const above = await realRootOf(dirname(root));
  return { path: join(above.path, basename(root)), exists: false };
}

/**
 * Errors where the OS can't get past this segment either, so the file operation after the
 * walk fails or creates that one entry inside the root. Anything else, such as a real path
 * longer than PATH_MAX that the OS still follows link by link, is refused.
 */
const STOPS_THE_OS_TOO = new Set(['ENOENT', 'ENOTDIR', 'EACCES']);

/**
 * Whether `segments`, walked from `realRoot` one at a time the way the OS resolves a path,
 * stay inside it. A symlink's target is walked in its place, and `..` steps to the parent of
 * where the walk really is, never back up the link's own name. Nothing outside the root is
 * read: a step that is neither inside it nor on the way to it is refused before it is taken,
 * so the answer doesn't depend on what exists out there. A segment the OS can't get past
 * either (see STOPS_THE_OS_TOO) ends the walk inside; any other error refuses.
 */
async function walkStaysInside(realRoot: string, segments: string[], path: string): Promise<boolean> {
  let current = realRoot;
  const pending = [...segments];
  let hops = 0;
  while (pending.length > 0) {
    const segment = pending.shift()!;
    if (segment === '' || segment === '.') continue;
    const next = segment === '..' ? dirname(current) : join(current, segment);
    if (!isInside(realRoot, next)) {
      if (!isInside(next, realRoot)) return false;
      // An ancestor of the real root is a real folder: nothing there to resolve.
      current = next;
      continue;
    }
    if (segment === '..') {
      current = next;
      continue;
    }
    let target: string;
    try {
      if (!(await lstat(next)).isSymbolicLink()) {
        current = next;
        continue;
      }
      target = await readlink(next);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      // No file system accepts a name over 255 characters, so the OS stops at this segment too.
      if (code === 'ENAMETOOLONG' && [...segment].length > 255) return true;
      return STOPS_THE_OS_TOO.has(code);
    }
    if (++hops > MAX_LINK_HOPS) {
      throw Object.assign(new Error(`ELOOP: too many symbolic links: ${path}`), { code: 'ELOOP' });
    }
    if (isAbsolute(target)) current = parse(target).root;
    pending.unshift(...target.split(sep));
  }
  return true;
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

  /** The root's real location, cached once the root exists so a root created later as a symlink is seen. */
  private async realRootPath(): Promise<string> {
    if (this.realRoot) return this.realRoot;
    const found = await realRootOf(this.rootPath);
    if (found.exists) this.realRoot = found.path;
    return found.path;
  }

  /**
   * The absolute path for `path`, refused when it leaves the root by name or when its real
   * location (symlinks resolved) is outside the root's. Callers do I/O on the returned path,
   * not the real one, so deleting a symlink removes the link and never its target.
   */
  private async resolvePath(path: string): Promise<string> {
    const clean = normalizeInsideRoot(path);
    const full = resolve(this.rootPath, clean);
    // Second line of defence, e.g. against a path the guard would let through.
    if (!isInside(this.rootPath, full)) throw new PathEscapeError(path);
    const realRoot = await this.realRootPath();
    let inside: boolean;
    try {
      // `full` never contains `..`: bun's realpath resolves `..` by name, not on disk.
      inside = isInside(realRoot, await realpath(full));
    } catch {
      inside = await walkStaysInside(realRoot, clean.split('/'), path);
    }
    if (!inside) throw new PathEscapeError(path, 'symlink');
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
    // A rename would replace a symlink rather than write through it, so a link keeps the direct write.
    if ((await lstat(fullPath).catch(() => null))?.isSymbolicLink()) {
      await writeFile(fullPath, content, 'utf-8');
      return;
    }
    // Written beside the target and renamed over it, so a reader sees the old or the new content, never a partial file.
    const temp = `${fullPath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, content, 'utf-8');
      await rename(temp, fullPath);
    } catch (err) {
      await unlink(temp).catch(() => {});
      throw err;
    }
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
