// View-only project copies in the site's private storage: one folder per copy at `snapshots/<id>/`,
// plus a metadata record per copy. A record exists only while its folder is complete.
import type { FileSystem } from '../../platform/fileSystem';
import { openDB, STORE_NAME } from '../../platform/handleStore';
import type { InMemoryFileSystem } from '../../platform/inMemoryFileSystem';
import { normalizeInsideRoot } from '../../platform/pathGuard';
import { snapshotSource, type ProjectSource } from '../../platform/projectSource';
import { WebFileSystem, webPathParts } from '../../platform/webFileSystem';
import type { EnsureDeps } from '../../storage/pins/ensurePin';
import type { Selection } from './selection';
import { vendorBases } from './vendorBases';

export interface CopyMeta {
  id: string;
  name: string;
  copiedAt: number;
  /** Files in the copy, saved bases included. */
  files: number;
}

export interface MetaStore {
  get(id: string): Promise<CopyMeta | undefined>;
  put(m: CopyMeta): Promise<void>;
  delete(id: string): Promise<void>;
  list(): Promise<CopyMeta[]>;
}

/** The storage copies live in. `FileSystem` has no folder removal, so the storage brings its own. */
export interface SnapshotRoot {
  fs: FileSystem;
  /** Removes the folder at `path` with everything in it. A folder that is already gone is not an error. */
  removeTree(path: string): Promise<void>;
}

export interface SnapshotStoreDeps {
  root: () => Promise<SnapshotRoot>;
  meta: MetaStore;
  /** Used at copy time only, to save public base projects into the copy. */
  ensure: EnsureDeps;
  /** Asks the browser to keep the site's storage; asked on the first copy. */
  persist?: () => Promise<boolean>;
}

type Accepted = Extract<Selection, { ok: true }>;

export interface SnapshotStore {
  create(sel: Accepted): Promise<CopyMeta>;
  /** Same id, new files. */
  replace(id: string, sel: Accepted): Promise<CopyMeta>;
  /** Newest first. */
  list(): Promise<CopyMeta[]>;
  findByName(name: string): Promise<CopyMeta[]>;
  open(id: string): Promise<{ ok: true; source: ProjectSource } | { ok: false; gone: true }>;
  remove(id: string): Promise<void>;
}

/** A picked file that isn't UTF-8 text. Copies hold text only: storing other bytes as text would change them. */
export class NotTextError extends Error {
  constructor(readonly path: string) {
    super(`${path} isn't a text file, and a copy holds only text. Remove it from the .archcanvas folder and pick the folder again.`);
    this.name = 'NotTextError';
  }
}

const SNAPSHOTS = 'snapshots';
const MAIN = '.archcanvas/main.yaml';
const dirOf = (id: string) => `${SNAPSHOTS}/${id}`;

/** A writable view of `dir` inside `fs`: paths are relative to `dir`, and none can leave it. */
function folderView(fs: FileSystem, dir: string, name: string): FileSystem {
  const at = (path: string): string => {
    const clean = normalizeInsideRoot(path);
    return clean === '' ? dir : `${dir}/${clean}`;
  };
  return {
    getName: () => name,
    getPath: () => {
      const root = fs.getPath();
      return root === null ? null : `${root.replace(/\/+$/, '')}/${dir}`;
    },
    readFile: async (p) => fs.readFile(at(p)),
    readFileBytes: async (p) => fs.readFileBytes(at(p)),
    stat: async (p) => fs.stat(at(p)),
    writeFile: async (p, content) => fs.writeFile(at(p), content),
    listFiles: async (p) => fs.listFiles(at(p)),
    exists: async (p) => fs.exists(at(p)),
    mkdir: async (p) => fs.mkdir(at(p)),
    listEntries: async (p) => fs.listEntries(at(p)),
    listFilesRecursive: async (p, ignore) =>
      (await fs.listFilesRecursive(at(p), ignore)).map((f) => f.slice(dir.length + 1)),
    deleteFile: async (p) => fs.deleteFile(at(p)),
  };
}

/** Every picked file as text, unchanged byte for byte (a BOM is kept). Throws NotTextError for any other file. */
async function readAll(sel: Accepted): Promise<{ path: string; text: string }[]> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const out: { path: string; text: string }[] = [];
  for (const { path, file } of sel.files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      throw new NotTextError(path);
    }
    out.push({ path, text });
  }
  return out;
}

export function createSnapshotStore(deps: SnapshotStoreDeps): SnapshotStore {
  let persistAsked = false;

  /** Writes `sel` as copy `id`. Replacing drops the old record first, so a record never names a half-written folder. */
  async function write(id: string, sel: Accepted, replacing: boolean): Promise<CopyMeta> {
    // Read and checked before anything is touched: a refused pick leaves storage, and any old copy, as it was.
    const texts = await readAll(sel);
    if (!persistAsked && deps.persist) {
      persistAsked = true;
      // Not awaited: the answer changes nothing here, and a browser may wait for the person to answer a prompt.
      void deps.persist().catch(() => false);
    }
    const root = await deps.root();
    const dir = dirOf(id);
    if (replacing) {
      await deps.meta.delete(id);
      await root.removeTree(dir);
    }
    try {
      const copy = folderView(root.fs, dir, sel.name);
      for (const { path, text } of texts) await copy.writeFile(path, text);
      // A base that can't be saved is not an error: opening the copy says it's missing.
      await vendorBases(copy, deps.ensure);
      const meta: CopyMeta = {
        id,
        name: sel.name,
        copiedAt: Date.now(),
        files: (await copy.listFilesRecursive('')).length,
      };
      await deps.meta.put(meta);
      return meta;
    } catch (err) {
      // The copy's own error is the one to report. Should the cleanup fail as well, the folder has no record,
      // so it is never listed or opened.
      await root.removeTree(dir).catch(() => undefined);
      throw err;
    }
  }

  const list = async () => (await deps.meta.list()).sort((a, b) => b.copiedAt - a.copiedAt);

  return {
    create: (sel) => write(crypto.randomUUID(), sel, false),
    replace: (id, sel) => write(id, sel, true),
    list,
    findByName: async (name) => (await list()).filter((m) => m.name === name),
    async open(id) {
      const meta = await deps.meta.get(id);
      if (!meta) return { ok: false, gone: true };
      const { fs } = await deps.root();
      const dir = dirOf(id);
      // A file, not the folder: OPFS `stat` of a folder fails, and storage cleared by the browser takes both.
      if (!(await fs.exists(`${dir}/${MAIN}`))) return { ok: false, gone: true };
      const view = folderView(fs, dir, meta.name);
      return { ok: true, source: snapshotSource(view, meta.name, new Date(meta.copiedAt).toLocaleString()) };
    },
    async remove(id) {
      await deps.meta.delete(id);
      await (await deps.root()).removeTree(dirOf(id));
    },
  };
}

/** Refuses the storage root itself: removeTree only ever removes one copy's folder. */
function folderPath(path: string): string[] {
  const parts = webPathParts(path);
  if (parts.length === 0) throw new Error('removeTree needs a folder inside the storage, not its root');
  return parts;
}

/** Copies in the origin private file system. */
export function opfsRoot(handle: FileSystemDirectoryHandle): SnapshotRoot {
  return {
    fs: new WebFileSystem(handle),
    async removeTree(path) {
      const parts = folderPath(path);
      const name = parts.pop()!;
      try {
        let dir = handle;
        for (const part of parts) dir = await dir.getDirectoryHandle(part);
        await dir.removeEntry(name, { recursive: true });
      } catch (err) {
        if ((err as { name?: string } | null)?.name !== 'NotFoundError') throw err;
      }
    },
  };
}

/** Copies in memory. Its folders exist only through their files, so removing the files removes the folder. */
export function memorySnapshotRoot(fs: InMemoryFileSystem): SnapshotRoot {
  return {
    fs,
    async removeTree(path) {
      folderPath(path);
      for (const file of await fs.listFilesRecursive(path)) await fs.deleteFile(file);
    },
  };
}

const META_PREFIX = 'snapshot:';

function isCopyMeta(value: unknown): value is CopyMeta {
  const m = value as Partial<CopyMeta> | null;
  return (
    typeof m === 'object' &&
    m !== null &&
    typeof m.id === 'string' &&
    typeof m.name === 'string' &&
    typeof m.copiedAt === 'number' &&
    typeof m.files === 'number'
  );
}

async function inStore<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDB();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const req = request(tx.objectStore(STORE_NAME));
    tx.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/** Copy records in the app's IndexedDB store, each under `snapshot:<id>`. No other key is read or written. */
export function idbMetaStore(): MetaStore {
  return {
    async get(id) {
      const value: unknown = await inStore('readonly', (s) => s.get(META_PREFIX + id));
      return isCopyMeta(value) ? value : undefined;
    },
    async put({ id, name, copiedAt, files }) {
      await inStore('readwrite', (s) => s.put({ id, name, copiedAt, files }, META_PREFIX + id));
    },
    async delete(id) {
      await inStore('readwrite', (s) => s.delete(META_PREFIX + id));
    },
    async list() {
      const range = IDBKeyRange.bound(META_PREFIX, `${META_PREFIX}￿`);
      const values: unknown[] = await inStore('readonly', (s) => s.getAll(range));
      return values.filter(isCopyMeta);
    },
  };
}

/** The app's store: copies in OPFS, records in IndexedDB, public bases fetched from GitHub with no token. */
export function browserSnapshotStore(): SnapshotStore {
  return createSnapshotStore({
    root: async () => opfsRoot(await navigator.storage.getDirectory()),
    meta: idbMetaStore(),
    ensure: {
      fetch: ((input, init) => globalThis.fetch(input, init)) as typeof fetch,
      // Page scripts and extensions could read any token the app held, so it never has one.
      tokenFor: async () => undefined,
      mayDownload: true,
    },
    persist: async () => (await navigator.storage.persisted()) || navigator.storage.persist(),
  });
}
