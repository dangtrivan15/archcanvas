import type { FileSystem } from '../platform/fileSystem';
import { PROJECT_FOLDER } from '../core/projectFolder';

const baseName = (filePath: string) => filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();

/**
 * File names under `archcanvas` that a session has registered or saved, or that were on disk when
 * its project was opened or at a later poll, kept after their canvas is unloaded, so a new file
 * never reuses one. Lower case.
 */
export interface SessionFileNames {
  note(filePath: string): void;
  has(name: string): boolean;
  /** A different project was opened: its files are its own. */
  clear(): void;
}

export function createSessionFiles(): SessionFileNames {
  const names = new Set<string>();
  return {
    note(filePath) {
      if (filePath !== '') names.add(baseName(filePath));
    },
    has: (name) => names.has(name.toLowerCase()),
    clear: () => names.clear(),
  };
}

/** Names of every entry under `archcanvas` on disk now; none when the folder can't be listed. */
export async function filesOnDisk(fs: FileSystem): Promise<string[]> {
  try {
    return (await fs.listEntries(PROJECT_FOLDER)).map((e) => e.name);
  } catch {
    return [];
  }
}
