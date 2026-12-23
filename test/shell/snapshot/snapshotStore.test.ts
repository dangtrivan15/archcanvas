import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import {
  createSnapshotStore,
  memorySnapshotRoot,
  selectProjectFiles,
  type CopyMeta,
  type MetaStore,
  type Selection,
  type SnapshotStore,
} from '@/shell/snapshot';
import { idbMetaStore, opfsRoot } from '@/shell/snapshot/snapshotStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ViewOnlyError } from '@/platform/readOnlyFileSystem';
import { NO_PROJECT_TEXT } from '@/platform/projectSource';
import { getHandle, storeHandle } from '@/platform/handleStore';
import { setLocalStorage } from '@/shell/openStore';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { fileAt, pick } from './pickedFiles';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const MAIN = stringify({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [{ id: 'a', type: 'compute/service' }] });
const NODEDEF = `kind: NodeDef
apiVersion: v1
metadata:
  name: x
  namespace: mine
  version: "1.0.0"
  displayName: X
  description: A local type
  icon: Box
  shape: rectangle
spec:
  ports: []
`;

type Accepted = Extract<Selection, { ok: true }>;

/** The first bytes of a PNG, and a macOS folder-settings file: neither is UTF-8. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0xff, 0xd8]);
const DS_STORE = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31, 0x00, 0x00, 0x10, 0x00, 0xfe, 0xc0, 0x80]);

async function accepted(files: Record<string, string | Uint8Array>): Promise<Accepted> {
  const sel = await selectProjectFiles(pick(files));
  if (!sel.ok) throw new Error(`refused: ${sel.reason}`);
  return sel;
}

function memoryMeta(): MetaStore & { all: Map<string, CopyMeta> } {
  const all = new Map<string, CopyMeta>();
  return {
    all,
    get: async (id) => all.get(id),
    put: async (m) => void all.set(m.id, { ...m }),
    delete: async (id) => void all.delete(id),
    list: async () => [...all.values()],
  };
}

const offline = (() => Promise.reject(new Error('no network in this test'))) as typeof fetch;

function mockStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

/** Every file under `snapshots/`, as stored. */
function stored(root: InMemoryFileSystem): Record<string, string> {
  return Object.fromEntries(Object.entries(root.getAll()).filter(([k]) => k.startsWith('snapshots/')));
}

function writeSpies(fs: InMemoryFileSystem) {
  const spies = [vi.spyOn(fs, 'writeFile'), vi.spyOn(fs, 'mkdir'), vi.spyOn(fs, 'deleteFile')];
  return () => spies.reduce((n, s) => n + s.mock.calls.length, 0);
}

describe('snapshot store', () => {
  let root: InMemoryFileSystem;
  let meta: ReturnType<typeof memoryMeta>;
  let persist: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  let store: SnapshotStore;
  let now: number;

  beforeEach(() => {
    root = new InMemoryFileSystem('opfs');
    meta = memoryMeta();
    persist = vi.fn(async () => true);
    now = Date.UTC(2026, 11, 20, 9, 30);
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    store = createSnapshotStore({
      root: async () => memorySnapshotRoot(root),
      meta,
      ensure: { fetch: offline, tokenFor: async () => undefined },
      persist,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('create writes under snapshots/<id> with relative paths and stores meta', async () => {
    const sel = await accepted({
      'repo/archcanvas/main.yaml': MAIN,
      'repo/archcanvas/nodedefs/x.yaml': NODEDEF,
      'repo/src/index.ts': 'export {}\n',
    });
    const copy = await store.create(sel);

    expect(copy).toEqual({ id: copy.id, name: 'Shop', copiedAt: now, files: 2 });
    expect(copy.id).toMatch(/^[A-Za-z0-9-]+$/);
    expect(stored(root)).toEqual({
      [`snapshots/${copy.id}/archcanvas/main.yaml`]: MAIN,
      [`snapshots/${copy.id}/archcanvas/nodedefs/x.yaml`]: NODEDEF,
    });
    expect(Object.keys(root.getAll()).every((k) => !k.startsWith('/'))).toBe(true);
    expect(meta.all.get(copy.id)).toEqual(copy);
    expect(await store.list()).toEqual([copy]);
  });

  it('copies unusual names with their exact paths, and text byte for byte', async () => {
    const odd = {
      'archcanvas/my canvas.yaml': 'a: 1\n',
      'archcanvas/日本.yaml': 'name: 東京\r\n',
      'archcanvas/🙂.yaml': '﻿smile: 🙂\n',
      'archcanvas/.hidden.yaml': 'hidden: true\n',
    };
    const files: Record<string, string> = { 'repo/archcanvas/main.yaml': MAIN };
    for (const [p, c] of Object.entries(odd)) files[`repo/${p}`] = c;
    const copy = await store.create(await accepted(files));
    for (const [p, c] of Object.entries(odd)) {
      expect(await root.readFile(`snapshots/${copy.id}/${p}`)).toBe(c);
    }
  });

  it('leaves out files ArchCanvas never reads (a .DS_Store, a PNG) and the canvases still open', async () => {
    const sel = await accepted({
      'repo/archcanvas/main.yaml': MAIN,
      'repo/archcanvas/.DS_Store': DS_STORE,
      'repo/archcanvas/exports/diagram.png': PNG,
      'repo/archcanvas/nodedefs/x.yaml': NODEDEF,
      'repo/archcanvas/nodedefs/.DS_Store': DS_STORE,
    });
    expect(sel.files).toHaveLength(5);

    const copy = await store.create(sel);
    expect(copy.files).toBe(2);
    expect(stored(root)).toEqual({
      [`snapshots/${copy.id}/archcanvas/main.yaml`]: MAIN,
      [`snapshots/${copy.id}/archcanvas/nodedefs/x.yaml`]: NODEDEF,
    });
    expect(meta.all.get(copy.id)).toEqual(copy);

    const opened = await store.open(copy.id);
    if (!opened.ok) throw new Error('expected the copy to open');
    setLocalStorage(mockStorage());
    session.file.setState({ project: null, fs: null, source: null, status: 'idle', error: null, dirtyCanvases: new Set() });
    await session.file.getState().openProject(opened.source);
    expect(session.file.getState().status).toBe('loaded');
    expect(session.file.getState().project?.root.data.nodes?.map((n) => n.id)).toEqual(['a']);

    // A replace leaves them out the same way.
    const again = await store.replace(copy.id, sel);
    expect(again.files).toBe(2);
    expect(Object.keys(stored(root)).sort()).toEqual([
      `snapshots/${copy.id}/archcanvas/main.yaml`,
      `snapshots/${copy.id}/archcanvas/nodedefs/x.yaml`,
    ]);
  });

  it('a selection without a text main.yaml is no project, and nothing is written', async () => {
    const handMade: Accepted = {
      ok: true,
      name: 'Shop',
      files: [
        { path: 'archcanvas/main.yaml', file: fileAt('repo/archcanvas/main.yaml', PNG) },
        { path: 'archcanvas/a.yaml', file: fileAt('repo/archcanvas/a.yaml', 'a: 1\n') },
      ],
    };
    const writes = writeSpies(root);
    await expect(store.create(handMade)).rejects.toThrow(NO_PROJECT_TEXT);
    expect(writes()).toBe(0);
    expect(meta.all.size).toBe(0);
    expect(persist).not.toHaveBeenCalled();
  });

  it('open returns a read-only source', async () => {
    const copy = await store.create(
      await accepted({ 'repo/archcanvas/main.yaml': MAIN, 'repo/archcanvas/nodedefs/x.yaml': NODEDEF }),
    );
    const writes = writeSpies(root);

    const opened = await store.open(copy.id);
    if (!opened.ok) throw new Error('expected the copy to open');
    const { source } = opened;
    expect(source.kind).toBe('snapshot');
    expect(source.capabilities).toEqual({ write: false, watch: false });
    expect(source.name).toBe('Shop');
    expect(source.detail).toBe(new Date(now).toLocaleString());
    expect(source.fs.getName()).toBe('Shop');
    expect(await source.fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
    expect(await source.fs.listFilesRecursive('archcanvas')).toEqual([
      'archcanvas/main.yaml',
      'archcanvas/nodedefs/x.yaml',
    ]);
    await expect(source.fs.writeFile('archcanvas/main.yaml', 'x')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(source.fs.deleteFile('archcanvas/main.yaml')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(source.fs.mkdir('archcanvas/new')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(source.fs.readFile('../other/x')).rejects.toThrow(/escapes/);

    setLocalStorage(mockStorage());
    session.file.setState({ project: null, fs: null, source: null, status: 'idle', error: null, dirtyCanvases: new Set() });
    await session.file.getState().openProject(source);
    expect(session.file.getState().status).toBe('loaded');
    expect(writes()).toBe(0);
    expect(await root.readFile(`snapshots/${copy.id}/archcanvas/main.yaml`)).toBe(MAIN);
  });

  it('open reports gone after the folder is deleted', async () => {
    const copy = await store.create(await accepted({ 'repo/archcanvas/main.yaml': MAIN }));
    for (const file of await root.listFilesRecursive(`snapshots/${copy.id}`)) await root.deleteFile(file);
    expect(await store.open(copy.id)).toEqual({ ok: false, gone: true });
    expect(await store.open('no-such-copy')).toEqual({ ok: false, gone: true });
  });

  it('replace swaps the files and keeps the id', async () => {
    const first = await store.create(
      await accepted({ 'repo/archcanvas/main.yaml': MAIN, 'repo/archcanvas/old.yaml': 'old: 1\n' }),
    );
    now += 60_000;
    const renamed = stringify({ apiVersion: 'archcanvas/v1', project: { name: 'Shop 2' }, nodes: [] });
    const second = await store.replace(
      first.id,
      await accepted({ 'repo/archcanvas/main.yaml': renamed, 'repo/archcanvas/new.yaml': 'new: 1\n' }),
    );

    expect(second).toEqual({ id: first.id, name: 'Shop 2', copiedAt: now, files: 2 });
    expect(stored(root)).toEqual({
      [`snapshots/${first.id}/archcanvas/main.yaml`]: renamed,
      [`snapshots/${first.id}/archcanvas/new.yaml`]: 'new: 1\n',
    });
    expect(await store.list()).toEqual([second]);
  });

  it('a pick that cannot be read leaves the old copy as it was', async () => {
    const first = await store.create(await accepted({ 'repo/archcanvas/main.yaml': MAIN }));
    const before = stored(root);
    const unreadable = new DOMException('The file could not be read.', 'NotReadableError');
    const sel = await accepted({ 'repo/archcanvas/main.yaml': MAIN, 'repo/archcanvas/a.yaml': 'a: 1\n' });
    Object.defineProperty(sel.files[1].file, 'arrayBuffer', { value: () => Promise.reject(unreadable) });

    await expect(store.replace(first.id, sel)).rejects.toBe(unreadable);
    expect(stored(root)).toEqual(before);
    expect(await store.list()).toEqual([first]);
  });

  it('remove deletes the files and the meta', async () => {
    const a = await store.create(await accepted({ 'repo/archcanvas/main.yaml': MAIN }));
    now += 1;
    const b = await store.create(await accepted({ 'other/archcanvas/main.yaml': MAIN }));
    await store.remove(a.id);

    expect(await root.exists(`snapshots/${a.id}`)).toBe(false);
    expect(await root.exists(`snapshots/${b.id}/archcanvas/main.yaml`)).toBe(true);
    expect(meta.all.has(a.id)).toBe(false);
    expect(await store.list()).toEqual([b]);
    // Removing a copy that is already gone is not an error.
    await expect(store.remove(a.id)).resolves.toBeUndefined();
  });

  it('a failed copy leaves nothing behind', async () => {
    const quota = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    const write = root.writeFile.bind(root);
    let calls = 0;
    vi.spyOn(root, 'writeFile').mockImplementation(async (path, content) => {
      calls += 1;
      if (calls === 3) throw quota;
      return write(path, content);
    });
    const sel = await accepted({
      'repo/archcanvas/main.yaml': MAIN,
      'repo/archcanvas/a.yaml': 'a: 1\n',
      'repo/archcanvas/b.yaml': 'b: 1\n',
      'repo/archcanvas/c.yaml': 'c: 1\n',
    });

    await expect(store.create(sel)).rejects.toBe(quota);
    expect(stored(root)).toEqual({});
    expect(await root.exists('snapshots')).toBe(false);
    expect(meta.all.size).toBe(0);
  });

  it('a failed replace leaves nothing behind, not even the old copy', async () => {
    const first = await store.create(await accepted({ 'repo/archcanvas/main.yaml': MAIN }));
    const quota = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    vi.spyOn(root, 'writeFile').mockRejectedValue(quota);

    await expect(store.replace(first.id, await accepted({ 'repo/archcanvas/main.yaml': MAIN }))).rejects.toBe(quota);
    expect(stored(root)).toEqual({});
    expect(meta.all.size).toBe(0);
    expect(await store.open(first.id)).toEqual({ ok: false, gone: true });
  });

  it('persist is asked once', async () => {
    const sel = await accepted({ 'repo/archcanvas/main.yaml': MAIN });
    expect(persist).not.toHaveBeenCalled();
    const a = await store.create(sel);
    await store.create(sel);
    await store.replace(a.id, sel);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('a persist request that never answers does not hold the copy up', async () => {
    persist.mockImplementation(() => new Promise<boolean>(() => {}));
    await expect(store.create(await accepted({ 'repo/archcanvas/main.yaml': MAIN }))).resolves.toMatchObject({
      name: 'Shop',
    });
  });

  it('lists newest first and finds copies by name', async () => {
    const shop = await accepted({ 'repo/archcanvas/main.yaml': MAIN });
    const other = await accepted({ 'other/archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nnodes: []\n' });
    const first = await store.create(shop);
    now += 1000;
    const middle = await store.create(other);
    now += 1000;
    const last = await store.create(shop);

    expect((await store.list()).map((m) => m.id)).toEqual([last.id, middle.id, first.id]);
    expect((await store.findByName('Shop')).map((m) => m.id)).toEqual([last.id, first.id]);
    expect(await store.findByName('other')).toEqual([middle]);
    expect(await store.findByName('shop')).toEqual([]);
  });

  it('opening a copy with a saved base makes no writes and no requests', async () => {
    const REV = 'a'.repeat(40);
    const fake = fakeGitHub([
      {
        owner: 'acme',
        repo: 'platform',
        commits: {
          [REV]: {
            'archcanvas/main.yaml': stringify({
              apiVersion: 'archcanvas/v1',
              project: { name: 'Platform' },
              nodes: [{ id: 'api', type: 'compute/service' }],
            }),
          },
        },
      },
    ]);
    const withBase = createSnapshotStore({
      root: async () => memorySnapshotRoot(root),
      meta,
      ensure: { fetch: fake.fetch, tokenFor: async () => undefined },
    });
    const main = stringify({
      apiVersion: 'archcanvas/v1',
      extends: 'platform',
      projects: { platform: { git: 'https://github.com/acme/platform', rev: REV } },
      nodes: [{ id: 'web', add: true, type: 'compute/service' }],
    });
    const copy = await withBase.create(await accepted({ 'repo/archcanvas/main.yaml': main }));
    expect(await root.exists(`snapshots/${copy.id}/archcanvas/vendor/github.com/acme/platform/${REV}/archcanvas/complete.json`)).toBe(true);

    const writes = writeSpies(root);
    const requests = fake.requests.length;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const opened = await withBase.open(copy.id);
    if (!opened.ok) throw new Error('expected the copy to open');

    setLocalStorage(mockStorage());
    session.base.getState().reset();
    session.file.setState({ project: null, fs: null, source: null, status: 'idle', error: null, dirtyCanvases: new Set() });
    await session.file.getState().openProject(opened.source);
    expect(session.file.getState().status).toBe('loaded');
    await session.base.getState().load();
    expect(session.base.getState().status).toBe('ready');

    expect(writes()).toBe(0);
    expect(fake.requests.length).toBe(requests);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('browser metadata', () => {
  beforeEach(() => {
    indexedDB.deleteDatabase('archcanvas');
  });

  it('lives under snapshot: keys and leaves other keys alone', async () => {
    const handle = { name: 'my-project', kind: 'directory' } as unknown as FileSystemDirectoryHandle;
    await storeHandle('my-project', handle);
    await storeHandle('open:123', handle);
    const metaStore = idbMetaStore();
    const a: CopyMeta = { id: 'a', name: 'Shop', copiedAt: 1, files: 2 };
    const b: CopyMeta = { id: 'b', name: 'Other', copiedAt: 2, files: 3 };
    await metaStore.put(a);
    await metaStore.put(b);

    expect(await metaStore.get('a')).toEqual(a);
    expect(await metaStore.get('missing')).toBeUndefined();
    expect((await metaStore.list()).sort((x, y) => x.copiedAt - y.copiedAt)).toEqual([a, b]);
    expect(await getHandle('snapshot:a')).toEqual(a);

    await metaStore.delete('a');
    expect(await metaStore.list()).toEqual([b]);
    expect(await getHandle('my-project')).toEqual(handle);
    expect(await getHandle('open:123')).toEqual(handle);
  });
});

describe('private storage folders', () => {
  /** A directory handle tree held in maps, with the calls OPFS gets. */
  function fakeDir(name: string, children: Record<string, unknown> = {}) {
    const entries = new Map(Object.entries(children));
    const removed: string[] = [];
    const notFound = () => new DOMException(`${name}: not found`, 'NotFoundError');
    const handle = {
      kind: 'directory',
      name,
      removed,
      async getDirectoryHandle(child: string) {
        const entry = entries.get(child);
        if (!entry) throw notFound();
        return entry;
      },
      async removeEntry(child: string, opts?: { recursive?: boolean }) {
        if (!entries.has(child)) throw notFound();
        if (!opts?.recursive) throw new DOMException('not empty', 'InvalidModificationError');
        entries.delete(child);
        removed.push(child);
      },
    };
    return handle;
  }

  it('removeTree removes the whole folder, and a gone folder is not an error', async () => {
    const snapshots = fakeDir('snapshots', { abc: fakeDir('abc') });
    const opfs = fakeDir('', { snapshots });
    const root = opfsRoot(opfs as unknown as FileSystemDirectoryHandle);

    await root.removeTree('snapshots/abc');
    expect(snapshots.removed).toEqual(['abc']);
    await expect(root.removeTree('snapshots/abc')).resolves.toBeUndefined();
    await expect(root.removeTree('elsewhere/abc')).resolves.toBeUndefined();
    await expect(root.removeTree('')).rejects.toThrow();
    await expect(root.removeTree('../x')).rejects.toThrow(/escapes/);
  });

  it('removeTree passes on any failure other than not found', async () => {
    const opfs = fakeDir('', {});
    opfs.removeEntry = async () => {
      throw new DOMException('denied', 'NotAllowedError');
    };
    await expect(opfsRoot(opfs as unknown as FileSystemDirectoryHandle).removeTree('x')).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
  });

  it('the in-memory root removes every file under the folder and nothing else', async () => {
    const fs = new InMemoryFileSystem('mem');
    fs.seed({ 'snapshots/a/x.yaml': '1', 'snapshots/a/sub/y.yaml': '2', 'snapshots/ab/z.yaml': '3' });
    await memorySnapshotRoot(fs).removeTree('snapshots/a');
    expect(Object.keys(fs.getAll())).toEqual(['snapshots/ab/z.yaml']);
    await expect(memorySnapshotRoot(fs).removeTree('')).rejects.toThrow();
  });
});
