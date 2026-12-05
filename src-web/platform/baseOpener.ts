import type { FileSystem } from './fileSystem';
import type { ProjectOpener } from '../storage/extendsResolver';
import { isTauriRuntime } from './filePicker';
import { resolveTauriPath } from './tauriPath';
import { WebFileSystem } from './webFileSystem';

/** Whether a base project could be opened, and when not, what the user can do about it. */
export type BaseAccess =
  | { status: 'ok' }
  | { status: 'needs-folder' | 'needs-permission' | 'unreachable'; reason?: string };

const MAIN_FILE = '.archcanvas/main.yaml';

/** IndexedDB key of the folder the user chose for `baseName`, per opened project. */
export function baseHandleKey(openedKey: string, baseName: string): string {
  return `base:${openedKey}:${baseName}`;
}

/** The stored-handle key "Open base project" uses on the web, apart from Recent projects' keys. */
export function openBaseKey(openedKey: string, baseName: string): string {
  return `open-base:${openedKey}:${baseName}`;
}

/** Whether a declared path stays inside the folder it is declared from, so the web opener needs no stored handle for it. */
export function declaredPathStaysInside(declaredPath: string): boolean {
  const normalized = declaredPath.replace(/\\/g, '/');
  return !isAbsolute(normalized) && normalizeSegments(normalized, false) !== null;
}

/** Collapses `.` and `..`; returns null when a `..` climbs above the start of a relative path. */
function normalizeSegments(path: string, absolute: boolean): string[] | null {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) {
        if (absolute) continue;
        return null;
      }
      out.pop();
    } else out.push(part);
  }
  return out;
}

const isAbsolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:\//.test(p);

/** The folder `declaredPath` names from `fromPath`, as an absolute path with `..` collapsed. */
function resolveDeclared(fromPath: string, declaredPath: string): string {
  const declared = declaredPath.replace(/\\/g, '/');
  const joined = isAbsolute(declared) ? declared : resolveTauriPath(fromPath.replace(/\\/g, '/'), declared);
  const drive = /^[A-Za-z]:/.exec(joined)?.[0] ?? '';
  const parts = normalizeSegments(joined.slice(drive.length), true) ?? [];
  return `${drive}/${parts.join('/')}`;
}

function isInside(path: string, dir: string): boolean {
  const d = dir.replace(/\\/g, '/').replace(/\/+$/, '');
  return path === d || path.startsWith(`${d}/`);
}

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission(d: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

/**
 * One opener per opened project. It never prompts: a prompt needs a user gesture, and
 * those come only from the banner's buttons (`baseStore.chooseFolder` / `allowAccess`).
 * Every outcome goes to `record`, so a caller that gets null can tell why.
 */
export function createBaseOpener(ctx: {
  openedFs: FileSystem;
  openedKey: string;
  record: (baseName: string, declaredPath: string, access: BaseAccess) => void;
}): ProjectOpener {
  const { openedFs, openedKey, record } = ctx;

  const tauri: ProjectOpener = async ({ name, declaredPath, override, from }) => {
    const declared = override ?? declaredPath;
    const fail = (reason: string) => {
      record(name, declared, { status: 'unreachable', reason });
      return null;
    };
    const fromPath = from.getPath();
    if (fromPath === null) return fail('the project that declares it has no folder path');
    const dir = resolveDeclared(fromPath, declared);
    try {
      const { homeDir } = await import('@tauri-apps/api/path');
      if (!isInside(dir, await homeDir())) return fail('the folder is outside your home folder');
      const { TauriFileSystem } = await import('./tauriFileSystem');
      const fs = new TauriFileSystem(dir);
      if (!(await fs.exists(MAIN_FILE))) return fail(`no project found at ${dir}`);
      record(name, declared, { status: 'ok' });
      return fs;
    } catch (err) {
      return fail(reasonOf(err));
    }
  };

  /** Walks `segments` down from `root`; null when a folder is missing. */
  const descend = async (root: FileSystemDirectoryHandle, segments: string[]) => {
    let dir = root;
    for (const s of segments) {
      try {
        dir = await dir.getDirectoryHandle(s);
      } catch {
        return null;
      }
    }
    return dir;
  };

  /**
   * Every web project this opener has given out, the opened one first. The same folder always
   * gets the same filesystem, so the resolver's identity check sees an `extends` cycle.
   */
  const given: { handle: FileSystemDirectoryHandle; fs: WebFileSystem }[] = [];
  if ('getRootHandle' in openedFs) given.push({ handle: (openedFs as WebFileSystem).getRootHandle(), fs: openedFs as WebFileSystem });
  const sameFolder = async (a: FileSystemDirectoryHandle, b: FileSystemDirectoryHandle) => {
    if (a === b) return true;
    try {
      return typeof a.isSameEntry === 'function' && (await a.isSameEntry(b));
    } catch {
      return false;
    }
  };

  const web: ProjectOpener = async ({ name, declaredPath, override, from }) => {
    const declared = override ?? declaredPath;
    const give = async (handle: FileSystemDirectoryHandle) => {
      for (const g of given) {
        if (await sameFolder(g.handle, handle)) {
          if (await g.fs.exists(MAIN_FILE)) {
            record(name, declared, { status: 'ok' });
            return g.fs;
          }
          return undefined;
        }
      }
      const fs = new WebFileSystem(handle);
      given.push({ handle, fs });
      if (await fs.exists(MAIN_FILE)) {
        record(name, declared, { status: 'ok' });
        return fs;
      }
      return undefined;
    };

    // A path that stays inside the folder it is declared from needs no stored handle.
    const normalized = declared.replace(/\\/g, '/');
    const segments = isAbsolute(normalized) ? null : normalizeSegments(normalized, false);
    const root = from instanceof WebFileSystem ? from.getRootHandle() : (openedFs as WebFileSystem).getRootHandle();
    if (segments) {
      const dir = await descend(root, segments);
      const fs = dir && (await give(dir));
      if (fs) return fs;
      record(name, declared, { status: 'unreachable', reason: `no project found at '${declared}' inside the opened folder` });
      return null;
    }

    try {
      const { getHandle } = await import('./handleStore');
      const handle = await getHandle(baseHandleKey(openedKey, name));
      if (!handle) {
        record(name, declared, { status: 'needs-folder' });
        return null;
      }
      const perm = await (handle as PermissionHandle).queryPermission({ mode: 'read' });
      if (perm !== 'granted') {
        record(name, declared, { status: 'needs-permission' });
        return null;
      }
      const fs = await give(handle);
      if (fs) return fs;
      record(name, declared, { status: 'needs-folder', reason: `no project found in '${handle.name}'` });
      return null;
    } catch (err) {
      record(name, declared, { status: 'unreachable', reason: reasonOf(err) });
      return null;
    }
  };

  return async (p) => {
    if (isTauriRuntime()) return tauri(p);
    if ('getRootHandle' in openedFs) return web(p);
    record(p.name, p.override ?? p.declaredPath, {
      status: 'unreachable',
      reason: 'this platform cannot open other projects',
    });
    return null;
  };
}
