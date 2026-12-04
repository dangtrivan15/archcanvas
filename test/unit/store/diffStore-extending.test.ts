import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useHistoryStore } from '@/store/historyStore';
import { useDiffStore } from '@/store/diffStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useGraphStore } from '@/store/graphStore';
import type { Canvas } from '@/types';

const M = '.archcanvas/main.yaml';
const api = { id: 'api', type: 'compute/service' };
const db = { id: 'db', type: 'data/database' };
const y = (d: unknown) => stringify(d);
const statuses = () => {
  const c = useDiffStore.getState().canvasDiffs.get(ROOT_CANVAS_KEY);
  return c ? Object.fromEntries([...c.nodes].map(([id, n]) => [id, n.status])) : {};
};

describe('the git overlay on an extending project', () => {
  let core: InMemoryFileSystem;
  let app: InMemoryFileSystem;

  async function open(ownNodes: unknown[], opener?: () => Promise<InMemoryFileSystem | null>) {
    core = new InMemoryFileSystem('core');
    core.seed({ [M]: y({ apiVersion: 'v1', project: { name: 'Core' }, nodes: [api, db] }) });
    app = new InMemoryFileSystem('app');
    app.seed({ [M]: y({ apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: ownNodes }) });
    useBaseStore.getState().setOpenerOverride(opener ?? (async () => core));
    await useFileStore.getState().openProject(app);
  }
  const head = (nodes: unknown[]) =>
    new Map<string, Canvas>([[ROOT_CANVAS_KEY, { nodes, edges: [], entities: [] } as unknown as Canvas]]);

  beforeEach(() => {
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    useHistoryStore.getState().clear();
    useDiffStore.getState().clear();
    useDiskSyncStore.getState().reset();
    useBaseStore.getState().reset();
  });
  afterEach(() => {
    useBaseStore.getState().setOpenerOverride(null);
    useBaseStore.getState().reset();
    useDiffStore.getState().clear();
  });

  it('save with the overlay on leaves an unchanged extending canvas unmarked', async () => {
    const own = [{ id: 'db', remove: true }, { id: 'x', add: true, type: 'data/cache' }];
    await open(own);
    await vi.waitFor(() => expect(useBaseStore.getState().status).toBe('ready'));
    useDiffStore.getState().computeFromCanvases(head(own), 'HEAD');
    expect(statuses()).toEqual({});
    await useFileStore.getState().save();
    expect(statuses()).toEqual({});
  });

  it('save after an edit marks only that edit, and a second save keeps it', async () => {
    const own = [{ id: 'x', add: true, type: 'data/cache' }];
    await open(own);
    await vi.waitFor(() => expect(useBaseStore.getState().status).toBe('ready'));
    useDiffStore.getState().computeFromCanvases(head(own), 'HEAD');
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'z', add: true, type: 'data/cache' } as never);
    await useFileStore.getState().save();
    await useFileStore.getState().save();
    expect(statuses()).toEqual({ z: 'added' });
  });

  it('recomputes when the base becomes ready, leaving no ghost beside the real node', async () => {
    let reachable = false;
    await open([], async () => (reachable ? core : null));
    await vi.waitFor(() => expect(useBaseStore.getState().status).not.toBe('loading'));
    expect(useBaseStore.getState().status).not.toBe('ready');
    // HEAD had an entry on db that has since been dropped; without the base it reads as a removed node.
    useDiffStore.getState().computeFromCanvases(head([{ id: 'db', displayName: 'Old' }]), 'HEAD');
    expect(statuses()).toEqual({ db: 'removed' });
    reachable = true;
    await useBaseStore.getState().load();
    await vi.waitFor(() => expect(statuses()).toEqual({ db: 'modified' }));
  });
});
