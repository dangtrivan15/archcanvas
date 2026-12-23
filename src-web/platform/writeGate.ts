import type { FileSystem } from './fileSystem';
import { ViewOnlyError } from './readOnlyFileSystem';

/** A file system whose every write asks first; see `gatedFileSystem`. */
export interface GatedFileSystem extends FileSystem {
  /** The file system reads, and the writes allowed, go to. */
  readonly inner: FileSystem;
  /**
   * Each write refused, as `method path`, oldest first. A refused write never reaches `inner`, so this is where
   * a test sees that something tried.
   */
  readonly refused: readonly string[];
}

/**
 * `inner` behind a write gate. Each write calls `mayWrite()` at that moment: refused, it rejects with the
 * `ViewOnlyError` a read-only file system throws, and `inner` never sees it. Reads pass straight through. The gate
 * has no `readOnly` flag: a static flag would disagree with a later answer.
 */
export function gatedFileSystem(inner: FileSystem, mayWrite: () => boolean): GatedFileSystem {
  const refused: string[] = [];
  const refuse = (method: string, path: string): Promise<never> => {
    refused.push(`${method} ${path}`);
    return Promise.reject(new ViewOnlyError(path));
  };
  return {
    inner,
    refused,
    getName: () => inner.getName(),
    getPath: () => inner.getPath(),
    readFile: (p) => inner.readFile(p),
    readFileBytes: (p) => inner.readFileBytes(p),
    stat: (p) => inner.stat(p),
    listFiles: (p) => inner.listFiles(p),
    exists: (p) => inner.exists(p),
    listEntries: (p) => inner.listEntries(p),
    listFilesRecursive: (p, ignore) => inner.listFilesRecursive(p, ignore),
    writeFile: (p, content) => (mayWrite() ? inner.writeFile(p, content) : refuse('writeFile', p)),
    mkdir: (p) => (mayWrite() ? inner.mkdir(p) : refuse('mkdir', p)),
    deleteFile: (p) => (mayWrite() ? inner.deleteFile(p) : refuse('deleteFile', p)),
  };
}
