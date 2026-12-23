import type { FileSystem } from '../platform/fileSystem';

/** True when `path` does not exist or holds only whitespace. */
export async function isMissingOrEmpty(fs: FileSystem, path: string): Promise<boolean> {
  if (!(await fs.exists(path))) return true;
  return (await fs.readFile(path)).trim() === '';
}
