// The host's files as a project source: an in-memory folder that holds exactly the files a host handed, read only.
import type { ProjectFile } from './contract';
import { PROJECT_FOLDER } from '@/core/projectFolder';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { normalizeInsideRoot } from '@/platform/pathGuard';
import type { ProjectSource } from '@/platform/projectSource';
import { readOnlyFileSystem } from '@/platform/readOnlyFileSystem';
import { MAX_BYTES, MAX_FILES } from '@/storage/pins/github';

/** The files a host handed that lie under `archcanvas/`: normalised path → content. */
export type HeldFiles = Readonly<Record<string, string>>;

const INSIDE = `${PROJECT_FOLDER}/`;

/**
 * The files the project is made of. A path is kept only when it stays inside the root and lies under
 * `archcanvas/`; any other is ignored. Of two entries for one path, the last wins.
 */
export function keptFiles(files: readonly ProjectFile[]): HeldFiles {
  const kept: Record<string, string> = {};
  for (const { path, content } of files) {
    let normalised: string;
    try {
      normalised = normalizeInsideRoot(path);
    } catch {
      continue;
    }
    if (normalised.startsWith(INSIDE)) kept[normalised] = content;
  }
  return kept;
}

/** Why `files` are over the limits pins and copies use, in one line; null when they are within them. */
export function limitRefusal(files: HeldFiles): string | null {
  const paths = Object.keys(files);
  if (paths.length > MAX_FILES) {
    return `The files are over the limit of ${MAX_FILES} files under ${INSIDE} (${paths.length} were handed).`;
  }
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const path of paths) bytes += encoder.encode(files[path]).byteLength;
  if (bytes > MAX_BYTES) {
    const mb = (n: number) => `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;
    return `The files are over the limit of ${mb(MAX_BYTES)} under ${INSIDE} (${mb(bytes)} were handed).`;
  }
  return null;
}

/**
 * The kept files, refused whole when they are over the limits. A refused copy carries its files too, so a
 * copy handed again can be compared with it.
 */
export function acceptFiles(
  files: readonly ProjectFile[],
): { ok: true; files: HeldFiles } | { ok: false; files: HeldFiles; message: string } {
  const kept = keptFiles(files);
  const message = limitRefusal(kept);
  return message === null ? { ok: true, files: kept } : { ok: false, files: kept, message };
}

/** Whether two copies hold the same files: one object, or the same paths with the same contents. */
export function sameFiles(a: HeldFiles | null, b: HeldFiles | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const paths = Object.keys(a).sort();
  const others = Object.keys(b).sort();
  if (paths.length !== others.length || paths.some((path, i) => path !== others[i])) return false;
  return paths.every((path) => a[path] === b[path]);
}

/** The folder the session opens, and the source over it. The controller swaps the folder's contents with `replaceAll`. */
export function createFilesSource(): { mem: InMemoryFileSystem; source: ProjectSource } {
  const mem = new InMemoryFileSystem('project');
  const source: ProjectSource = {
    kind: 'memory',
    fs: readOnlyFileSystem(mem),
    name: 'project',
    capabilities: {
      // A getter, read at each use: the edit half answers from the controller's current mode here. In M3 every
      // mode is shown as view, so the files are never written.
      get write() {
        return false;
      },
      watch: false,
    },
  };
  return { mem, source };
}
