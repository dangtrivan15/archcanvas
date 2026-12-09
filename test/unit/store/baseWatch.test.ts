import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FileSystem } from '@/platform/fileSystem';
import type { DiskWatcherOptions } from '@/storage/diskWatcher';

const created: { fs: FileSystem; opts: DiskWatcherOptions; stop: ReturnType<typeof vi.fn> }[] = [];
vi.mock('@/storage/diskWatcher', () => ({
  createDiskWatcher: (fs: FileSystem, opts: DiskWatcherOptions) => {
    const stop = vi.fn();
    created.push({ fs, opts, stop });
    return { stop, pollNow: async () => {} };
  },
}));

const { stringify } = await import('yaml');
const { InMemoryFileSystem } = await import('@/platform/inMemoryFileSystem');
const { ROOT_CANVAS_KEY } = await import('@/storage/fileResolver');
const { contentHash } = await import('@/storage/contentHash');
const { useBaseStore } = await import('@/store/baseStore');
const { useFileStore } = await import('@/store/fileStore');
const { useGraphStore } = await import('@/store/graphStore');
const { useHistoryStore } = await import('@/store/historyStore');
const { useDiffStore } = await import('@/store/diffStore');
const { useDiskSyncStore } = await import('@/store/diskSyncStore');
const { getCombined, toCombined } = await import('@/store/combinedCanvas');
const { watchBaseFiles } = await import('@/store/baseWatch');
type Canvas = import('@/types').Canvas;

const M = '.archcanvas/main.yaml';
const y = (d: Record<string, unknown>) => stringify(d);
const api = { id: 'api', type: 'compute/service' };
const db = { id: 'db', type: 'data/database' };

function mem(name: string, files: Record<string, string>) {
  const fs = new InMemoryFileSystem(name);
  fs.seed(files);
  return fs;
}
const baseYaml = (...nodes: unknown[]) => y({ apiVersion: 'v1', project: { name: 'Core' }, nodes });
const ownYaml = (...nodes: unknown[]) =>
  y({ apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes });

describe('watchBaseFiles', () => {
  let core: InstanceType<typeof InMemoryFileSystem>;
  let app: InstanceType<typeof InMemoryFileSystem>;
  let unwatch: () => void;
  const file = () => useFileStore.getState();
  const base = () => useBaseStore.getState();
  const sync = () => useDiskSyncStore.getState();

  async function openApp(ownNodes: unknown[]) {
    core = mem('core', { [M]: baseYaml(api, db) });
    app = mem('app', { [M]: ownYaml(...ownNodes) });
    base().setOpenerOverride(async ({ entry }) => {
      if ((entry as { path?: string }).path !== 'core') throw new Error('no project found there');
      return core;
    });
    await file().openProject(app);
    await vi.waitFor(() => expect(base().status).toBe('ready'));
    await vi.waitFor(() => expect(created.length).toBeGreaterThan(0));
  }

  beforeEach(() => {
    created.length = 0;
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    useHistoryStore.getState().clear();
    useDiffStore.getState().clear();
    sync().reset();
    base().reset();
    unwatch = watchBaseFiles();
  });

  afterEach(() => {
    unwatch();
    sync().reset();
    base().setOpenerOverride(null);
    base().reset();
    vi.restoreAllMocks();
  });

  it('watches the base filesystem with the hashes of its loaded files', async () => {
    await openApp([]);
    expect(created).toHaveLength(1);
    expect(created[0].fs).toBe(core);
    expect(created[0].opts.watched().get(M)).toBe(contentHash(await core.readFile(M)));
  });

  it('a base file change reloads the base and bumps version', async () => {
    await openApp([]);
    const before = base().version;
    core.seed({ [M]: baseYaml(api, db, { id: 'cache', type: 'data/cache' }) });
    await created[0].opts.onBatch([{ path: M, content: await core.readFile(M) }]);
    await vi.waitFor(() => expect(base().version).toBe(before + 1));
    expect(base().canvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)).toContain('cache');
    // The watchers restart on the new file list.
    await vi.waitFor(() => expect(created).toHaveLength(2));
    expect(created[0].stop).toHaveBeenCalled();
  });

  it("a base change while this project's canvas is dirty keeps the edits, raises no conflict, and lists a now-missing entry as an issue", async () => {
    await openApp([{ id: 'db', displayName: 'Mine' }]);
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'extra', add: true, type: 'data/cache' } as never);
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
    const before = base().version;

    core.seed({ [M]: baseYaml(api) });
    await created[0].opts.onBatch([{ path: M, content: await core.readFile(M) }]);
    await vi.waitFor(() => expect(base().version).toBe(before + 1));

    expect(sync().conflicts.size).toBe(0);
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
    const ids = file().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.map((n) => n.id);
    expect(ids).toEqual(expect.arrayContaining(['db', 'extra']));
    const combined = getCombined(ROOT_CANVAS_KEY)!;
    expect(combined.issues.map((i) => i.code)).toContain('patch-target-missing');
    expect(combined.canvas.nodes!.map((n) => n.id)).toContain('extra');
  });

  it('an agent rewrite of the patch file while the base is ready recomputes the combined canvas', async () => {
    await openApp([]);
    expect((getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === 'db') as { displayName?: string }).displayName).toBeUndefined();
    app.seed({ [M]: ownYaml({ id: 'db', displayName: 'Theirs' }) });
    await sync().applyBatch([{ path: M, content: await app.readFile(M) }], app);
    expect((getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === 'db') as { displayName?: string }).displayName).toBe('Theirs');
    expect(sync().conflicts.size).toBe(0);
  });

  it('with unsaved edits an agent rewrite of the patch file raises the existing conflict, and Compare shows combined against combined', async () => {
    await openApp([]);
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'mine', add: true, type: 'data/cache' } as never);
    app.seed({ [M]: ownYaml({ id: 'db', displayName: 'Theirs' }) });
    await sync().applyBatch([{ path: M, content: await app.readFile(M) }], app);
    expect(sync().conflicts.get(ROOT_CANVAS_KEY)).toMatchObject({ kind: 'changed', origin: 'watch' });

    sync().compare(ROOT_CANVAS_KEY);
    const diff = useDiffStore.getState().canvasDiffs.get(ROOT_CANVAS_KEY)!;
    const statuses = Object.fromEntries([...diff.nodes].map(([id, n]) => [id, n.status]));
    // Base nodes are never ghosts or additions; only the two sides' differences show.
    expect(statuses.api).toBeUndefined();
    expect(statuses.db).toBe('modified');
    expect(statuses.mine).toBe('added');
    const baseIds = [...useDiffStore.getState().baseCanvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)];
    expect(new Set(baseIds).size).toBe(baseIds.length);
    expect(baseIds).toEqual(expect.arrayContaining(['api', 'db']));
  });

  it("the git overlay on an extending canvas marks only this project's changes since HEAD", async () => {
    await openApp([]);
    // HEAD had an entry on db that has since been dropped.
    const head = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, { nodes: [{ id: 'db', displayName: 'Old' }], edges: [], entities: [] } as unknown as Canvas],
    ]);
    useDiffStore.getState().computeFromCanvases(head, 'HEAD');
    const diff = useDiffStore.getState().canvasDiffs.get(ROOT_CANVAS_KEY)!;
    expect(diff.nodes.get('api')?.status).toBeUndefined();
    expect(diff.nodes.get('db')?.status).toBe('modified');
  });

  it('toCombined reads patch-ness from the revision it composes, not from the open project', async () => {
    await openApp([]);
    core.seed({ '.archcanvas/sub.yaml': baseYaml({ id: 'w', type: 'compute/worker' }) });
    await base().reload();
    // The base has a `sub` canvas; HEAD's root patch referenced a patch file for it.
    useBaseStore.setState({
      canvases: new Map([...base().canvases, ['sub', { nodes: [{ id: 'w', type: 'compute/worker' }] } as unknown as Canvas]]),
    });
    const head = new Map<string, Canvas>([
      [ROOT_CANVAS_KEY, { nodes: [{ id: 'sub', ref: 'sub.yaml' }] } as unknown as Canvas],
      ['sub', { nodes: [{ id: 'w', displayName: 'Old' }] } as unknown as Canvas],
    ]);
    const out = toCombined(head);
    expect(out.get('sub')!.nodes).toEqual([expect.objectContaining({ id: 'w', type: 'compute/worker', displayName: 'Old' })]);
  });

  it('Overwrite of the root also writes a referenced canvas that was never written', async () => {
    app = mem('app', { [M]: y({ apiVersion: 'v1', project: { name: 'P' }, nodes: [db] }) });
    await file().openProject(app);
    file().registerCanvas('fresh', '.archcanvas/fresh.yaml', { nodes: [], edges: [], entities: [] } as never);
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'fresh', ref: 'fresh.yaml' } as never);
    app.seed({ [M]: y({ apiVersion: 'v1', project: { name: 'P' }, nodes: [db, { id: 'x', type: 'data/cache' }] }) });
    await sync().applyBatch([{ path: M, content: await app.readFile(M) }], app);
    expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(true);
    expect(await app.exists('.archcanvas/fresh.yaml')).toBe(false);
    await sync().overwrite(ROOT_CANVAS_KEY);
    expect(await app.exists('.archcanvas/fresh.yaml')).toBe(true);
  });

  it('the first hashes are what the load read: a change made right after that read is not adopted', async () => {
    const readsOfMain = async (mutateAt: number) => {
      core = mem('core', { [M]: baseYaml(api, db) });
      app = mem('app', { [M]: ownYaml() });
      const realRead = core.readFile.bind(core);
      let reads = 0;
      vi.spyOn(core, 'readFile').mockImplementation(async (p: string) => {
        const text = await realRead(p);
        if (p === M && ++reads === mutateAt) core.seed({ [M]: baseYaml(api, db, { id: 'late', type: 'data/cache' }) });
        return text;
      });
      created.length = 0;
      base().reset();
      base().setOpenerOverride(async () => core);
      await file().openProject(app);
      await vi.waitFor(() => expect(base().status).toBe('ready'));
      return { reads, original: contentHash(baseYaml(api, db)), now: contentHash(await realRead(M)) };
    };
    // Count how often the loader reads main.yaml, then change it right after the last read.
    const { reads } = await readsOfMain(0);
    vi.restoreAllMocks();
    const { original, now } = await readsOfMain(reads);
    const known = created[created.length - 1].opts.watched().get(M);
    expect(known).toBe(original);
    expect(known).not.toBe(now);
  });

  it('the base watch survives a failed reload and the next change brings the base back', async () => {
    await openApp([]);
    core.seed({ [M]: 'nodes: [unclosed' });
    await created[0].opts.onBatch([{ path: M, content: await core.readFile(M) }]);
    await vi.waitFor(() => expect(base().status).toBe('failed'));
    await vi.waitFor(() => expect(created).toHaveLength(2));
    expect(created[1].stop).not.toHaveBeenCalled();
    expect(created[1].opts.watched().get(M)).toBe(contentHash(await core.readFile(M)));

    core.seed({ [M]: baseYaml(api, db, { id: 'cache', type: 'data/cache' }) });
    await created[1].opts.onBatch([{ path: M, content: await core.readFile(M) }]);
    await vi.waitFor(() => expect(base().status).toBe('ready'));
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.map((n) => n.id)).toContain('cache');
  });

  describe('Overwrite writes only the never-written canvases the written canvas reaches', () => {
    const fresh = { nodes: [], edges: [], entities: [] } as never;
    async function conflictOnRoot() {
      app = mem('app', { [M]: y({ apiVersion: 'v1', project: { name: 'P' }, nodes: [db] }) });
      await file().openProject(app);
      return async () => {
        useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' } as never);
        app.seed({ [M]: y({ apiVersion: 'v1', project: { name: 'P' }, nodes: [db, { id: 'theirs', type: 'data/cache' }] }) });
        await sync().applyBatch([{ path: M, content: await app.readFile(M) }], app);
        expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(true);
      };
    }

    it('a child only an unsaved canvas references is not written', async () => {
      const raise = await conflictOnRoot();
      file().registerCanvas('api', '.archcanvas/api.yaml', { nodes: [{ id: 'db2', ref: 'db2.yaml' }], edges: [], entities: [] } as never);
      file().registerCanvas('db2', '.archcanvas/db2.yaml', fresh);
      await raise();
      await sync().overwrite(ROOT_CANVAS_KEY);
      expect(await app.exists('.archcanvas/api.yaml')).toBe(false);
      expect(await app.exists('.archcanvas/db2.yaml')).toBe(false);
    });

    it('children reached through refs, directly and through each other, are written', async () => {
      const raise = await conflictOnRoot();
      file().registerCanvas('api', '.archcanvas/api.yaml', { nodes: [{ id: 'db2', ref: 'db2.yaml' }], edges: [], entities: [] } as never);
      file().registerCanvas('db2', '.archcanvas/db2.yaml', fresh);
      useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'api', ref: 'api.yaml' } as never);
      await raise();
      await sync().overwrite(ROOT_CANVAS_KEY);
      expect(await app.exists('.archcanvas/api.yaml')).toBe(true);
      expect(await app.exists('.archcanvas/db2.yaml')).toBe(true);
    });
  });

  it('the base watch stops on reset', async () => {
    await openApp([]);
    base().reset();
    expect(created[0].stop).toHaveBeenCalled();
  });
});
