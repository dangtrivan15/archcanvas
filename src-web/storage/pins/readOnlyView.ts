import type { FileSystem } from '../../platform/fileSystem';

const READ_ONLY = 'A base project is read-only';

/** A read-only filesystem rooted at `dir` inside `fs`; every write rejects. */
export function readOnlyView(fs: FileSystem, dir: string, name: string): FileSystem {
  const inside = (path: string): string =>
    path === '' || path === '.' ? dir : `${dir}/${path.replace(/^\.\//, '')}`;
  const reject = () => Promise.reject(new Error(READ_ONLY));
  return {
    getName: () => name,
    getPath: () => {
      const root = fs.getPath();
      return root === null ? null : `${root.replace(/\/+$/, '')}/${dir}`;
    },
    readFile: (p) => fs.readFile(inside(p)),
    readFileBytes: (p) => fs.readFileBytes(inside(p)),
    stat: (p) => fs.stat(inside(p)),
    listFiles: (p) => fs.listFiles(inside(p)),
    exists: (p) => fs.exists(inside(p)),
    listEntries: (p) => fs.listEntries(inside(p)),
    async listFilesRecursive(p, ignore) {
      const files = await fs.listFilesRecursive(inside(p), ignore);
      return files.map((f) => f.slice(dir.length + 1));
    },
    writeFile: reject,
    mkdir: reject,
    deleteFile: reject,
  };
}
