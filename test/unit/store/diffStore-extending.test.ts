import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Canvas } from '@/types';
import type { GitProvider } from '@/platform/git';
import { readGitBaseline } from '@/core/diff/gitBaseline';
import { memorySource } from '@/platform/projectSource';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const M = 'archcanvas/main.yaml';
const api = { id: 'api', type: 'compute/service' };
const db = { id: 'db', type: 'data/database' };
const y = (d: unknown) => stringify(d);
const statuses = () => {
  const c = session.diff.getState().canvasDiffs.get(ROOT_CANVAS_KEY);
  return c ? Object.fromEntries([...c.nodes].map(([id, n]) => [id, n.status])) : {};
};

describe('the git overlay on an extending project', () => {
  let core: InMemoryFileSystem;
  let app: InMemoryFileSystem;

  async function open(ownNodes: unknown[], opener?: () => Promise<InMemoryFileSystem>) {
    core = new InMemoryFileSystem('core');
    core.seed({ [M]: y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [api, db] }) });
    app = new InMemoryFileSystem('app');
    app.seed({ [M]: y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: ownNodes }) });
    session.base.getState().setOpenerOverride(opener ?? (async () => core));
    await session.file.getState().openProject(memorySource(app));
  }
  const head = (nodes: unknown[]) =>
    new Map<string, Canvas>([[ROOT_CANVAS_KEY, { nodes, edges: [], entities: [] } as unknown as Canvas]]);

  beforeEach(() => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    session.history.getState().clear();
    session.diff.getState().clear();
    session.diskSync.getState().reset();
    session.base.getState().reset();
  });
  afterEach(() => {
    session.base.getState().setOpenerOverride(null);
    session.base.getState().reset();
    session.diff.getState().clear();
  });

  it('save with the overlay on leaves an unchanged extending canvas unmarked', async () => {
    const own = [{ id: 'db', remove: true }, { id: 'x', add: true, type: 'data/cache' }];
    await open(own);
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    session.diff.getState().computeFromCanvases(head(own), 'HEAD');
    expect(statuses()).toEqual({});
    await session.file.getState().save();
    expect(statuses()).toEqual({});
  });

  it('save after an edit marks only that edit, and a second save keeps it', async () => {
    const own = [{ id: 'x', add: true, type: 'data/cache' }];
    await open(own);
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    session.diff.getState().computeFromCanvases(head(own), 'HEAD');
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'z', add: true, type: 'data/cache' } as never);
    await session.file.getState().save();
    await session.file.getState().save();
    expect(statuses()).toEqual({ z: 'added' });
  });

  it('recomputes when the base becomes ready, leaving no ghost beside the real node', async () => {
    let reachable = false;
    await open([], async () => {
      if (!reachable) throw new Error('no project found there');
      return core;
    });
    await vi.waitFor(() => expect(session.base.getState().status).not.toBe('loading'));
    expect(session.base.getState().status).not.toBe('ready');
    // HEAD had an entry on db that has since been dropped; without the base it reads as a removed node.
    session.diff.getState().computeFromCanvases(head([{ id: 'db', displayName: 'Old' }]), 'HEAD');
    expect(statuses()).toEqual({ db: 'removed' });
    reachable = true;
    await session.base.getState().load();
    await vi.waitFor(() => expect(statuses()).toEqual({ db: 'modified' }));
  });

  it('a clean tree identical to HEAD shows no marks, typeless entries included', async () => {
    const own = [
      { id: 'api', args: { language: 'Rust' } },
      { id: 'cache', type: 'compute/service', add: true, position: { x: 600, y: 300 } },
    ];
    await open(own);
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    const atHead = await app.readFile(M);
    const git: GitProvider = { isRepository: async () => true, readFileAtRef: async (_ref, path) => (path === M ? atHead : null) };
    const baseline = await readGitBaseline('HEAD', git, app);
    expect(baseline.errors).toEqual([]);
    expect(baseline.canvases.get(ROOT_CANVAS_KEY)!.nodes).toEqual(own);
    session.diff.getState().computeFromCanvases(baseline.canvases, 'HEAD');
    expect(statuses()).toEqual({});
  });
});

describe('the diff views when another project opens', () => {
  const plain = (name: string) => {
    const fs = new InMemoryFileSystem(name);
    fs.seed({ [M]: y({ apiVersion: 'archcanvas/v1', project: { name }, nodes: [api] }) });
    return fs;
  };
  const showing = (baseRef: string) =>
    session.diff.getState().computeFromCanvases(new Map([[ROOT_CANVAS_KEY, { nodes: [db] } as unknown as Canvas]]), baseRef);

  beforeEach(() => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    session.diff.getState().clear();
    session.diskSync.getState().reset();
  });
  afterEach(() => session.diff.getState().clear());

  it('opening another project turns the git overlay off', async () => {
    await session.file.getState().openProject(memorySource(plain('one')));
    showing('HEAD');
    expect(session.diff.getState().enabled).toBe(true);
    await session.file.getState().openProject(memorySource(plain('two')));
    const d = session.diff.getState();
    expect(d.enabled).toBe(false);
    expect(d.baselineOwn.size).toBe(0);
    expect(d.canvasDiffs.size).toBe(0);
  });

  it('loading another project ends a Compare', async () => {
    await session.file.getState().openProject(memorySource(plain('one')));
    showing('disk');
    await session.file.getState().loadProject(plain('two'));
    const d = session.diff.getState();
    expect(d.enabled).toBe(false);
    expect(d.baseRef).toBe('HEAD');
    expect(d.baselineOwn.size).toBe(0);
  });

  it('a reload of the same project keeps the overlay', async () => {
    const one = plain('one');
    await session.file.getState().openProject(memorySource(one));
    showing('HEAD');
    await session.file.getState().loadProject(session.file.getState().fs!);
    expect(session.diff.getState().enabled).toBe(true);
    expect(session.diff.getState().baselineOwn.size).toBe(1);
  });
});
