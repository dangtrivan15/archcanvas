// Saves a copy's base projects into the copy itself, at pick time, so the copy opens offline with them.
import type { FileSystem } from '../../platform/fileSystem';
import type { EnsureDeps } from '../../storage/pins/ensurePin';
import { createPinOpener } from '../../storage/pins/opener';
import { mainMapping } from './selection';
import { MAIN_PATH } from '../../core/projectFolder';

const MAIN = MAIN_PATH;

/** The base `fs`'s main.yaml extends and its `projects:` entry; null when it extends nothing that is declared. */
async function declaredBase(fs: FileSystem): Promise<{ name: string; entry: unknown } | null> {
  if (!(await fs.exists(MAIN))) return null;
  const doc = mainMapping(await fs.readFile(MAIN));
  const name = doc?.extends;
  const projects = doc?.projects;
  if (typeof name !== 'string' || typeof projects !== 'object' || projects === null || !Object.hasOwn(projects, name)) {
    return null;
  }
  return { name, entry: (projects as Record<string, unknown>)[name] };
}

/**
 * Walks the copy's `extends` chain with the pin opener, which keeps a vendored base whose copy is intact and
 * downloads any other public one into `copyFs` (still writable here; the copy is only opened read-only later).
 * A base that can't be saved (private, offline, the download broke off) ends the walk and is named in `missing`;
 * the copy is still usable, and opening it says that base wasn't saved with it.
 */
export async function vendorBases(copyFs: FileSystem, ensure: EnsureDeps): Promise<{ missing: string[] }> {
  const open = createPinOpener(copyFs, { ...ensure, mayDownload: true });
  const seen = new Set<FileSystem>([copyFs]);
  let project = copyFs;
  for (let base = await declaredBase(project); base; base = await declaredBase(project)) {
    let baseFs: FileSystem;
    try {
      baseFs = await open({ name: base.name, entry: base.entry, from: project });
    } catch {
      // Every failure here means the same to the copy: this base isn't in it. Opening the copy says so.
      return { missing: [base.name] };
    }
    // The opener gives one file system per pinned copy, so a chain that loops comes back to one already seen.
    if (seen.has(baseFs)) break;
    seen.add(baseFs);
    project = baseFs;
  }
  return { missing: [] };
}
