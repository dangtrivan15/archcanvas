import { readFile, writeFile, readdir, stat, mkdir, unlink, lstat, rename } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve, basename, join, relative, isAbsolute, sep } from 'node:path';
import type { Dirent } from 'node:fs';
import type { FileSystem } from './fileSystem';
import { LinkNotFollowedError, normalizeInsideRoot, PathEscapeError } from './pathGuard';

function isInside(root: string, full: string): boolean {
  const rel = relative(root, full);
  return !(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel));
}

export class NodeFileSystem implements FileSystem {
  private rootPath: string;
  /** Every symbolic link below the root that a call met, by its path from the root. */
  private links = new Set<string>();

  constructor(root: string) {
    this.rootPath = resolve(root);
  }

  getName(): string {
    return basename(this.rootPath);
  }

  getPath(): string {
    return this.rootPath;
  }

  /** The symbolic links met so far, which were treated as missing: paths from the root, sorted. */
  skippedLinks(): string[] {
    return [...this.links].sort();
  }

  /**
   * The absolute path for `path`, refused when it leaves the root by name or when any of its
   * segments below the root is a symbolic link. The root itself, and the folders above it, may
   * be links. With no link below the root and no `..` (the guard refuses it), the path cannot
   * lead out of the root.
   */
  private async resolvePath(path: string): Promise<string> {
    const clean = normalizeInsideRoot(path);
    const full = resolve(this.rootPath, clean);
    // Second line of defence, e.g. against a path the guard would let through.
    if (!isInside(this.rootPath, full)) throw new PathEscapeError(path);
    let rel = '';
    for (const segment of clean === '' ? [] : clean.split('/')) {
      rel = rel === '' ? segment : `${rel}/${segment}`;
      let isLink: boolean;
      try {
        isLink = (await lstat(join(this.rootPath, rel))).isSymbolicLink();
      } catch {
        // Every segment before this one is a real folder, so the file operation can get no
        // further than this check did: it fails with the same error, or creates real folders.
        break;
      }
      if (isLink) {
        const link = await this.onDisk(rel);
        this.links.add(link);
        throw new LinkNotFollowedError(link);
      }
    }
    return full;
  }

  /**
   * `rel` spelled as its folders list it, so one entry is recorded once on a file system that
   * ignores case or Unicode form. A segment with no single such match keeps the caller's spelling.
   */
  private async onDisk(rel: string): Promise<string> {
    const fold = (name: string) => name.normalize('NFC').toLowerCase();
    const out: string[] = [];
    for (const segment of rel.split('/')) {
      let names: string[];
      try {
        names = await readdir(join(this.rootPath, ...out));
      } catch {
        names = [];
      }
      const matches = names.includes(segment) ? [segment] : names.filter((n) => fold(n) === fold(segment));
      out.push(matches.length === 1 ? matches[0] : segment);
    }
    return out.join('/');
  }

  /**
   * `entries` without symbolic links. A skipped link is recorded only when it is a YAML file: a
   * listing is read only for canvas and type files, and any other file is read by its path, which
   * records a link on the way. `dir` is their folder as the caller gave it, which the caller has
   * already resolved; an entry's name is used as it is, whatever characters it has.
   */
  private async withoutLinks<T extends Dirent>(entries: T[], dir: string): Promise<T[]> {
    const base = normalizeInsideRoot(dir);
    const kept: T[] = [];
    for (const e of entries) {
      if (!e.isSymbolicLink()) kept.push(e);
      else if (/\.ya?ml$/.test(e.name)) this.links.add(await this.onDisk(base === '' ? e.name : `${base}/${e.name}`));
    }
    return kept;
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
    const entries = await this.withoutLinks(await readdir(fullPath, { withFileTypes: true }), path);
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
    const entries = await this.withoutLinks(await readdir(full, { withFileTypes: true }), path);
    return entries.map((e) => ({
      name: e.name,
      type: e.isDirectory() ? 'directory' as const : 'file' as const,
    }));
  }

  async listFilesRecursive(path: string, ignore: string[] = []): Promise<string[]> {
    const full = await this.resolvePath(path === '.' ? '' : path);
    const ignoreSet = new Set(ignore);
    const results: string[] = [];
    const withoutLinks = <T extends Dirent>(entries: T[], rel: string): Promise<T[]> => this.withoutLinks(entries, rel);

    async function walk(dir: string, rel: string) {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const e of await withoutLinks(entries.filter((e) => !ignoreSet.has(e.name)), rel)) {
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
