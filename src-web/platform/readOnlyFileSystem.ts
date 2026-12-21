import type { FileSystem } from './fileSystem';

export const VIEW_ONLY_TEXT = 'This project is view only.';

/** Thrown by a read-only file system when something tries to write. */
export class ViewOnlyError extends Error {
  constructor(readonly path: string) {
    super(VIEW_ONLY_TEXT);
    this.name = 'ViewOnlyError';
  }
}

/** Wrap `fs` so every read passes through and every write rejects with a `ViewOnlyError`. */
export function readOnlyFileSystem(fs: FileSystem): FileSystem {
  const reject = (path: string) => Promise.reject(new ViewOnlyError(path));
  return {
    readOnly: true,
    getName: () => fs.getName(),
    getPath: () => fs.getPath(),
    readFile: (p) => fs.readFile(p),
    readFileBytes: (p) => fs.readFileBytes(p),
    stat: (p) => fs.stat(p),
    listFiles: (p) => fs.listFiles(p),
    exists: (p) => fs.exists(p),
    listEntries: (p) => fs.listEntries(p),
    listFilesRecursive: (p, ignore) => fs.listFilesRecursive(p, ignore),
    writeFile: (p) => reject(p),
    mkdir: (p) => reject(p),
    deleteFile: (p) => reject(p),
  };
}
