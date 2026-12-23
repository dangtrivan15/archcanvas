import type { Page } from '@playwright/test';
import { filesFromFolder } from '../../helpers/fakeGitHub';

/** `text` with the project identity line: a column-0 `apiVersion:` line is replaced by it, else it goes first. */
export function withMarker(text: string): string {
  const line = 'apiVersion: archcanvas/v1';
  return /^apiVersion:.*$/m.test(text) ? text.replace(/^apiVersion:.*$/m, line) : `${line}\n${text}`;
}

/** `files` with the root `archcanvas/main.yaml` marked: these helpers stand for "a valid project". */
function markRoot(files: Record<string, string>): Record<string, string> {
  const main = 'archcanvas/main.yaml';
  return main in files ? { ...files, [main]: withMarker(files[main]) } : files;
}

/**
 * Opens a project on an in-memory filesystem holding `files` (project-relative paths). The files
 * stay readable and writable as `window.__files__`; directories exist while a file is under them.
 */
export async function openMemoryProject(page: Page, files: Record<string, string>, name = 'project'): Promise<void> {
  await openWith(page, files, name, null);
}

/** The detail the view-only chip shows, and the copy date it is built from. */
export const VIEW_ONLY_DETAIL = '19 Dec 2026, 14:05';

/**
 * Opens the same in-memory project as a view-only copy: its file system rejects every write, each
 * attempt is recorded in `window.__writes__`, and the source is a snapshot that can't write or watch.
 */
export async function openViewOnlyMemoryProject(page: Page, files: Record<string, string>, name = 'project'): Promise<void> {
  await openWith(page, files, name, VIEW_ONLY_DETAIL);
}

/** Opens `files` exactly as given, root included: for a folder that is not an ArchCanvas project. `viewOnly` opens it as a copy. */
export async function openUnmarkedMemoryProject(page: Page, files: Record<string, string>, viewOnly = false): Promise<void> {
  await openWith(page, files, 'project', viewOnly ? VIEW_ONLY_DETAIL : null, false);
}

async function openWith(
  page: Page,
  files: Record<string, string>,
  name: string,
  copyDetail: string | null,
  marked = true,
): Promise<void> {
  await page.evaluate(
    async ([initial, folder, detail]) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      const map = new Map<string, string>(Object.entries(initial));
      w.__files__ = map;
      const enoent = (p: string) => Object.assign(new Error('ENOENT ' + p), { code: 'ENOENT' });
      const under = (dir: string) => [...map.keys()].filter((k) => k.startsWith(dir + '/'));
      const readOnly = detail !== null;
      const writes: string[] = [];
      // A write the app's write gate refuses never reaches this file system: the gate lists it.
      Object.defineProperty(w, '__writes__', {
        configurable: true,
        get: () => [...writes, ...(w.__archcanvas_fileStore__.getState().fs?.refused ?? [])],
      });
      const refuse = (p: string): never => {
        writes.push(p);
        throw new Error('This project is view only.');
      };
      const fs = {
        readOnly,
        getName: () => folder,
        getPath: () => null,
        readFile: async (p: string) => {
          if (!map.has(p)) throw enoent(p);
          return map.get(p)!;
        },
        readFileBytes: async (p: string) => {
          if (!map.has(p)) throw enoent(p);
          return new TextEncoder().encode(map.get(p));
        },
        writeFile: async (p: string, c: string) => {
          if (readOnly) refuse(p);
          map.set(p, c);
        },
        exists: async (p: string) => map.has(p) || under(p).length > 0,
        mkdir: async (p: string) => {
          if (readOnly) refuse(p);
        },
        listFiles: async (dir: string) => under(dir).map((k) => k.slice(dir.length + 1)),
        listFilesRecursive: async (dir: string) => under(dir),
        listEntries: async (dir: string) => {
          const seen = new Map<string, 'file' | 'directory'>();
          for (const k of under(dir)) {
            const rest = k.slice(dir.length + 1);
            const slash = rest.indexOf('/');
            seen.set(slash < 0 ? rest : rest.slice(0, slash), slash < 0 ? 'file' : 'directory');
          }
          return [...seen].map(([entryName, type]) => ({ name: entryName, type }));
        },
        stat: async (p: string) => {
          if (map.has(p)) return { type: 'file' as const, size: map.get(p)!.length, mtimeMs: 0 };
          if (under(p).length > 0) return { type: 'directory' as const, size: 0, mtimeMs: 0 };
          throw enoent(p);
        },
        deleteFile: async (p: string) => {
          if (readOnly) refuse(p);
          if (!map.delete(p)) throw enoent(p);
        },
        // A web project: its folder is the only place copies of pinned projects can be written.
        getRootHandle: () => ({ name: folder }),
      };
      const asSource = (f: { getName(): string }) =>
        readOnly
          ? { kind: 'snapshot', fs: f, capabilities: { write: false, watch: false }, name: f.getName(), detail }
          : { kind: 'memory', fs: f, capabilities: { write: true, watch: true }, name: f.getName() };
      await w.__archcanvas_fileStore__.getState().openProject(asSource(fs));
    },
    [marked ? markRoot(files) : files, name, copyDetail] as const,
  );
}

/** The project files (its `archcanvas/` tree) of folder `dir` on disk, by project-relative path. */
export const projectFilesIn = (dir: string): Record<string, string> =>
  Object.fromEntries(Object.entries(filesFromFolder(dir)).filter(([path]) => path.startsWith('archcanvas/')));

/** The in-memory project's files as of now. */
export const memoryFiles = (page: Page): Promise<Record<string, string>> =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page.evaluate(() => Object.fromEntries((window as any).__files__ as Map<string, string>));
