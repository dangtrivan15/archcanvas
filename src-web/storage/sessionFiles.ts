import type { FileSystem } from '../platform/fileSystem';
import { PROJECT_FOLDER } from '../core/projectFolder';

/**
 * File names under `.archcanvas` that this session has registered or saved, or that
 * were on disk when the project was opened or at a later poll, kept after their canvas is
 * unloaded, so a new file never reuses one. Lower case.
 */
const names = new Set<string>();

const baseName = (filePath: string) => filePath.slice(filePath.lastIndexOf('/') + 1).toLowerCase();

export function noteSessionFile(filePath: string): void {
  if (filePath !== '') names.add(baseName(filePath));
}

export function isSessionFile(name: string): boolean {
  return names.has(name.toLowerCase());
}

/** Names of every entry under `.archcanvas` on disk now; none when the folder can't be listed. */
export async function filesOnDisk(fs: FileSystem): Promise<string[]> {
  try {
    return (await fs.listEntries(PROJECT_FOLDER)).map((e) => e.name);
  } catch {
    return [];
  }
}

/** A different project was opened: its files are its own. */
export function resetSessionFiles(): void {
  names.clear();
}
