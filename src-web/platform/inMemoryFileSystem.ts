import type { FileSystem } from './fileSystem';
import { normalizeInsideRoot } from './pathGuard';

function enoent(path: string): Error {
  const err = new Error(`ENOENT: no such file or directory, '${path}'`) as Error & { code: string };
  err.code = 'ENOENT';
  return err;
}

export class InMemoryFileSystem implements FileSystem {
  private files = new Map<string, string>();
  private _failPaths = new Set<string>();

  constructor(private name: string = 'untitled') {}

  getName(): string {
    return this.name;
  }

  getPath(): string | null {
    return null;
  }

  /** Make writeFile throw for the given path (for testing partial-failure scenarios). */
  failOnWrite(path: string): void {
    this._failPaths.add(path);
  }

  async readFile(path: string): Promise<string> {
    const content = this.files.get(this.normalize(path));
    if (content === undefined) {
      throw new Error(`File not found: ${path}`);
    }
    return content;
  }

  async readFileBytes(path: string): Promise<Uint8Array> {
    const content = this.files.get(this.normalize(path));
    if (content === undefined) {
      throw enoent(path);
    }
    return new TextEncoder().encode(content);
  }

  async stat(path: string): Promise<{ type: 'file' | 'directory'; size: number; mtimeMs: number }> {
    if (path === '.' || path === '') {
      return { type: 'directory', size: 0, mtimeMs: 0 };
    }
    const norm = this.normalize(path);
    const content = this.files.get(norm);
    if (content !== undefined) {
      return { type: 'file', size: new TextEncoder().encode(content).length, mtimeMs: 0 };
    }
    const prefix = norm + '/';
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) {
        return { type: 'directory', size: 0, mtimeMs: 0 };
      }
    }
    throw enoent(path);
  }

  async writeFile(path: string, content: string): Promise<void> {
    if (this._failPaths.has(this.normalize(path))) {
      throw new Error(`Simulated write failure: ${path}`);
    }
    this.files.set(this.normalize(path), content);
  }

  async listFiles(path: string): Promise<string[]> {
    const dir = this.normalize(path);
    const prefix = dir === '' ? '' : dir + '/';
    const results: string[] = [];
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) {
        const rest = key.slice(prefix.length);
        if (!rest.includes('/')) {
          results.push(rest);
        }
      }
    }
    return results;
  }

  async exists(path: string): Promise<boolean> {
    const norm = this.normalize(path);
    if (this.files.has(norm)) return true;
    const prefix = norm + '/';
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  }

  async mkdir(path: string): Promise<void> {
    // Directories are implicit in the file map; only the path is checked.
    this.normalize(path);
  }

  async listEntries(path: string): Promise<{ name: string; type: 'file' | 'directory' }[]> {
    const prefix = path === '.' || path === '' ? '' : this.normalize(path) + '/';
    const entries = new Map<string, 'file' | 'directory'>();

    for (const key of this.files.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const slashIdx = rest.indexOf('/');
      if (slashIdx === -1) {
        entries.set(rest, 'file');
      } else {
        const dirName = rest.slice(0, slashIdx);
        if (!entries.has(dirName)) {
          entries.set(dirName, 'directory');
        }
      }
    }

    return [...entries.entries()].map(([name, type]) => ({ name, type }));
  }

  async listFilesRecursive(path: string, ignore: string[] = []): Promise<string[]> {
    const prefix = path === '.' || path === '' ? '' : this.normalize(path) + '/';
    const ignoreSet = new Set(ignore);
    const results: string[] = [];

    for (const key of this.files.keys()) {
      if (prefix === '' || key.startsWith(prefix)) {
        const segments = key.split('/');
        if (segments.some((s) => ignoreSet.has(s))) continue;
        results.push(key);
      }
    }

    return results.sort();
  }

  async deleteFile(path: string): Promise<void> {
    const key = this.normalize(path);
    if (!this.files.has(key)) {
      throw new Error(`File not found: ${path}`);
    }
    this.files.delete(key);
  }

  /**
   * Makes `files` the whole contents in one step: files not named are gone, and a failing write path
   * whose file is gone stops failing. Each path is normalised as `writeFile` does; a path that would
   * leave the root throws before anything changes. Production API, unlike `seed`.
   */
  replaceAll(files: Readonly<Record<string, string>>): void {
    const next = new Map<string, string>();
    for (const [path, content] of Object.entries(files)) next.set(this.normalize(path), content);
    this.files = next;
    for (const path of this._failPaths) if (!next.has(path)) this._failPaths.delete(path);
  }

  /** Populate multiple files at once (test helper) */
  seed(files: Record<string, string>): void {
    for (const [path, content] of Object.entries(files)) {
      this.files.set(this.normalize(path), content);
    }
  }

  /** Return all files as a plain object (test helper) */
  getAll(): Record<string, string> {
    return Object.fromEntries(this.files);
  }

  private normalize(path: string): string {
    return normalizeInsideRoot(path);
  }
}
