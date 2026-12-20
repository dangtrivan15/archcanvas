import type { FileSystem } from '../../platform/fileSystem';
import { normalizeInsideRoot } from '../../platform/pathGuard';

const READ_ONLY = 'A base project is read-only';

/** A read-only filesystem rooted at `dir` inside `fs`; every write rejects. */
export function readOnlyView(fs: FileSystem, dir: string, name: string): FileSystem {
  /** Throws PathEscapeError for a path that is absolute, has a backslash or climbs out of the copy. */
  const inside = (path: string): string => {
    const clean = normalizeInsideRoot(path);
    return clean === '' ? dir : `${dir}/${clean}`;
  };
  const reject = () => Promise.reject(new Error(READ_ONLY));
  return {
    readOnly: true,
    getName: () => name,
    getPath: () => {
      const root = fs.getPath();
      return root === null ? null : `${root.replace(/\/+$/, '')}/${dir}`;
    },
    readFile: async (p) => fs.readFile(inside(p)),
    readFileBytes: async (p) => fs.readFileBytes(inside(p)),
    stat: async (p) => fs.stat(inside(p)),
    listFiles: async (p) => fs.listFiles(inside(p)),
    exists: async (p) => fs.exists(inside(p)),
    listEntries: async (p) => fs.listEntries(inside(p)),
    async listFilesRecursive(p, ignore) {
      const files = await fs.listFilesRecursive(inside(p), ignore);
      return files.map((f) => f.slice(dir.length + 1));
    },
    writeFile: reject,
    mkdir: reject,
    deleteFile: reject,
  };
}
