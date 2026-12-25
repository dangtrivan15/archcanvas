import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ensurePin } from '@/storage/pins/ensurePin';
import { parsePin } from '@/storage/pins/pin';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { setHandedBaseline } from '@/session/handedBaseline';
import { toggleDiffOverlay, refreshDiffAvailability } from '@/session/gitDiff';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { createTestSession, openInSession } from '../../helpers/session';
import type { Session } from '@/session';

const y = (d: unknown) => stringify(d);
const M = 'archcanvas/main.yaml';
const REV_A = 'a'.repeat(40);
const REV_B = 'b'.repeat(40);
const pin = (rev: string) => ({ git: 'https://github.com/acme/core', rev });
const coreYaml = (dbName: string) =>
  y({
    apiVersion: 'archcanvas/v1',
    project: { name: 'Core' },
    nodes: [
      { id: 'api', type: 'compute/service' },
      { id: 'db', type: 'data/database', displayName: dbName },
    ],
  });
const extendingRoot = (rev: string, nodes: unknown[] = []) =>
  y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: pin(rev) }, nodes });

/** The files of a folder, as a host would hand them: project-relative path to text. */
async function filesOf(fs: InMemoryFileSystem): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const path of await fs.listFilesRecursive('archcanvas')) out[path] = await fs.readFile(path);
  return out;
}

/** A project whose vendored core copy at `rev` has its db named `dbName`. */
async function vendored(rev: string, dbName: string, root: string): Promise<InMemoryFileSystem> {
  const fake = fakeGitHub([{ owner: 'acme', repo: 'core', commits: { [rev]: { [M]: coreYaml(dbName) } } }]);
  const fs = new InMemoryFileSystem('baseline');
  fs.seed({ [M]: root });
  await ensurePin(fs, parsePin('core', pin(rev)), { fetch: fake.fetch, tokenFor: async () => undefined });
  return fs;
}

const diffOf = (s: Session) => s.diff.getState();
const statuses = (s: Session) => {
  const c = diffOf(s).canvasDiffs.get(ROOT_CANVAS_KEY);
  return c ? Object.fromEntries([...c.nodes].map(([id, n]) => [id, n.status])) : {};
};

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

describe('a handed baseline on a plain project', () => {
  const baseline = {
    [M]: y({ apiVersion: 'archcanvas/v1', nodes: [{ id: 'api', type: 'compute/service' }, { id: 'db', type: 'data/database' }, { id: 'old', type: 'data/cache' }] }),
  };
  const current = {
    [M]: y({ apiVersion: 'archcanvas/v1', nodes: [{ id: 'api', type: 'compute/service' }, { id: 'db', type: 'data/database', displayName: 'New' }, { id: 'cache', type: 'data/cache' }] }),
  };

  it('is available without git', async () => {
    await openInSession(session, current);
    await refreshDiffAvailability(session);
    expect(diffOf(session).available).toBe(false);
    await setHandedBaseline(session, baseline);
    expect(diffOf(session).handed).not.toBeNull();
    expect(diffOf(session).available).toBe(true);
    await refreshDiffAvailability(session);
    expect(diffOf(session).available).toBe(true);
  });

  it('the toggle compares with the baseline', async () => {
    await openInSession(session, current);
    await setHandedBaseline(session, baseline);
    expect(diffOf(session).enabled).toBe(false);
    await toggleDiffOverlay(session);
    const d = diffOf(session);
    expect(d.enabled).toBe(true);
    expect(d.baseRef).toBe('baseline');
    expect(d.error).toBeNull();
    expect(d.projectDiff!.summary).toMatchObject({ nodesAdded: 1, nodesRemoved: 1, nodesModified: 1 });
    expect(statuses(session)).toEqual({ db: 'modified', cache: 'added', old: 'removed' });
  });

  it('a new baseline recomputes an enabled overlay and leaves a disabled one off', async () => {
    await openInSession(session, current);
    await setHandedBaseline(session, baseline);
    expect(diffOf(session).enabled).toBe(false);
    await setHandedBaseline(session, current);
    expect(diffOf(session).enabled).toBe(false);

    await toggleDiffOverlay(session);
    expect(diffOf(session).projectDiff!.summary).toMatchObject({ nodesAdded: 0, nodesRemoved: 0, nodesModified: 0 });
    await setHandedBaseline(session, baseline);
    expect(diffOf(session).enabled).toBe(true);
    expect(diffOf(session).projectDiff!.summary).toMatchObject({ nodesAdded: 1, nodesRemoved: 1, nodesModified: 1 });
  });

  it('opening a project clears the computed diff but keeps the baseline', async () => {
    await openInSession(session, current);
    await setHandedBaseline(session, baseline);
    await toggleDiffOverlay(session);
    expect(diffOf(session).enabled).toBe(true);
    await session.file.getState().openProject(memorySource(new InMemoryFileSystem('other')));
    expect(diffOf(session).enabled).toBe(false);
    expect(diffOf(session).projectDiff).toBeNull();
    expect(diffOf(session).handed).not.toBeNull();
  });

  it('null removes the baseline and turns a baseline overlay off', async () => {
    await openInSession(session, current);
    await setHandedBaseline(session, baseline);
    await toggleDiffOverlay(session);
    await setHandedBaseline(session, null);
    expect(diffOf(session).handed).toBeNull();
    expect(diffOf(session).enabled).toBe(false);
    expect(diffOf(session).available).toBe(false);
  });

  it('null leaves an overlay that compares with something else on', async () => {
    await openInSession(session, current);
    diffOf(session).computeFromCanvases(new Map(), 'HEAD');
    diffOf(session).setAvailable(true);
    await setHandedBaseline(session, null);
    expect(diffOf(session).enabled).toBe(true);
  });
});

describe('the before side uses the baseline vendored base', () => {
  let app: InMemoryFileSystem;
  const ownNodes = [{ id: 'x', add: true, type: 'data/cache' }];

  async function open(coreDb: string) {
    const core = new InMemoryFileSystem('core');
    core.seed({ [M]: coreYaml(coreDb) });
    app = new InMemoryFileSystem('app');
    app.seed({ [M]: extendingRoot(REV_A, ownNodes) });
    session.base.getState().setOpenerOverride(async () => core);
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
  }
  const baselineOf = async (dbName: string, rev = REV_B) => filesOf(await vendored(rev, dbName, extendingRoot(rev, ownNodes)));

  afterEach(() => {
    session.base.getState().setOpenerOverride(null);
  });

  it('shows the base node as modified when the baseline base differs', async () => {
    await open('Same');
    const result = await setHandedBaseline(session, await baselineOf('Older'));
    expect(result).toEqual({});
    await toggleDiffOverlay(session);
    expect(statuses(session)).toEqual({ db: 'modified' });
  });

  it('shows no change when the baseline base is the same as the open one', async () => {
    await open('Same');
    await setHandedBaseline(session, await baselineOf('Same'));
    await toggleDiffOverlay(session);
    expect(statuses(session)).toEqual({});
  });

  it('uses the base of the session when the baseline has no vendored copy, and reports nothing', async () => {
    await open('Same');
    const files = { [M]: extendingRoot(REV_B, ownNodes) };
    const result = await setHandedBaseline(session, files);
    expect(result).toEqual({});
    expect(diffOf(session).handed!.base).toBeUndefined();
    await toggleDiffOverlay(session);
    expect(statuses(session)).toEqual({});
  });

  it('falls back and reports a saved copy that cannot be read', async () => {
    await open('Same');
    const broken = new InMemoryFileSystem('broken');
    broken.seed({ [M]: extendingRoot(REV_B, ownNodes) });
    const fake = fakeGitHub([{ owner: 'acme', repo: 'core', commits: { [REV_B]: { [M]: 'apiVersion: archcanvas/v1\nnodes: [unclosed\n' } } }]);
    await ensurePin(broken, parsePin('core', pin(REV_B)), { fetch: fake.fetch, tokenFor: async () => undefined });
    const result = await setHandedBaseline(session, await filesOf(broken));
    expect(result.baseFailed).toEqual(expect.any(String));
    expect(diffOf(session).handed!.base).toBeUndefined();
    await toggleDiffOverlay(session);
    expect(statuses(session)).toEqual({});
  });

  it('reports a copy that was edited after it was saved, and falls back', async () => {
    await open('Same');
    const files = await baselineOf('Older');
    const edited = Object.keys(files).find((p) => p.endsWith(`${REV_B}/archcanvas/main.yaml`))!;
    files[edited] = coreYaml('Tampered');
    const result = await setHandedBaseline(session, files);
    expect(result.baseFailed).toContain("'core'");
    expect(diffOf(session).handed!.base).toBeUndefined();
    await toggleDiffOverlay(session);
    expect(statuses(session)).toEqual({});
  });

  it('keeps the baseline base across a save', async () => {
    await open('Same');
    await setHandedBaseline(session, await baselineOf('Older'));
    await toggleDiffOverlay(session);
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'z', add: true, type: 'data/cache' } as never);
    await session.file.getState().save();
    expect(diffOf(session).baseRef).toBe('baseline');
    expect(diffOf(session).beforeBase).toBeDefined();
    expect(statuses(session)).toEqual({ db: 'modified', z: 'added' });
    await session.file.getState().save();
    expect(statuses(session)).toEqual({ db: 'modified', z: 'added' });
  });

  it('keeps the baseline base when the open base reloads', async () => {
    await open('Same');
    await setHandedBaseline(session, await baselineOf('Older'));
    await toggleDiffOverlay(session);
    expect(statuses(session).db).toBe('modified');
    await session.base.getState().load();
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    await vi.waitFor(() => expect(statuses(session).db).toBe('modified'));
    expect(diffOf(session).baseRef).toBe('baseline');
  });
});

describe('an empty baseline', () => {
  const nodeCount = (n: number) =>
    y({ apiVersion: 'archcanvas/v1', nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, type: 'compute/service' })) });
  const added = () => diffOf(session).projectDiff!.summary.nodesAdded;

  it('marks every node added, and recomputes when the project changes', async () => {
    const fs = await openInSession(session, { [M]: nodeCount(1) });
    await setHandedBaseline(session, {});
    await toggleDiffOverlay(session);
    expect(diffOf(session).baseRef).toBe('baseline');
    expect(added()).toBe(1);
    fs.replaceAll({ [M]: nodeCount(3) });
    // Reloaded through the folder the session opened, as disk sync reloads it.
    await session.file.getState().loadProject(session.file.getState().fs!);
    diffOf(session).recompute();
    expect(added()).toBe(3);
  });

  it('recomputes when the base becomes ready after the overlay came on', async () => {
    const core = new InMemoryFileSystem('core');
    core.seed({ [M]: coreYaml('Db') });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    session.base.getState().setOpenerOverride(async () => {
      await gate;
      return core;
    });
    try {
      const app = new InMemoryFileSystem('app');
      app.seed({ [M]: extendingRoot(REV_A, [{ id: 'x', add: true, type: 'data/cache' }]) });
      await session.file.getState().openProject(memorySource(app));
      expect(session.base.getState().status).toBe('loading');
      await setHandedBaseline(session, {});
      await toggleDiffOverlay(session);
      expect(diffOf(session).baseCanvases.get(ROOT_CANVAS_KEY)).toBeUndefined();

      release();
      await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
      // The before side is combined with the base that came, as the shown side is.
      await vi.waitFor(() => expect(diffOf(session).baseCanvases.get(ROOT_CANVAS_KEY)?.nodes?.map((n) => n.id)).toEqual(['api', 'db']));
      expect(statuses(session)).toEqual({ x: 'added' });
    } finally {
      session.base.getState().setOpenerOverride(null);
    }
  });

  it('compared with git, an empty revision is not recomputed, as before', async () => {
    const fs = await openInSession(session, { [M]: nodeCount(1) });
    diffOf(session).computeFromCanvases(new Map(), 'HEAD');
    expect(added()).toBe(1);
    fs.replaceAll({ [M]: nodeCount(3) });
    // Reloaded through the folder the session opened, as disk sync reloads it.
    await session.file.getState().loadProject(session.file.getState().fs!);
    diffOf(session).recompute();
    expect(added()).toBe(1);
  });
});

describe('a stale result', () => {
  const ownNodes = [{ id: 'x', add: true, type: 'data/cache' }];

  it('is dropped when a later call has been made', async () => {
    const app = new InMemoryFileSystem('app');
    app.seed({ [M]: extendingRoot(REV_A, ownNodes) });
    await openInSession(session, app);
    const first = filesOf(await vendored(REV_A, 'First', extendingRoot(REV_A, ownNodes)));
    const second = filesOf(await vendored(REV_B, 'Second', extendingRoot(REV_B, ownNodes)));
    const p1 = setHandedBaseline(session, await first);
    const p2 = setHandedBaseline(session, await second);
    await Promise.all([p1, p2]);
    const base = diffOf(session).handed!.base!;
    expect((base.canvases.get(ROOT_CANVAS_KEY)!.nodes as { id: string; displayName?: string }[]).find((n) => n.id === 'db')!.displayName).toBe('Second');
  });

  it('is dropped when null comes after it', async () => {
    const app = new InMemoryFileSystem('app');
    app.seed({ [M]: extendingRoot(REV_A, ownNodes) });
    await openInSession(session, app);
    const files = await filesOf(await vendored(REV_A, 'First', extendingRoot(REV_A, ownNodes)));
    const p1 = setHandedBaseline(session, files);
    const p2 = setHandedBaseline(session, null);
    await Promise.all([p1, p2]);
    expect(diffOf(session).handed).toBeNull();
  });

  it('is dropped when the session was disposed', async () => {
    const app = new InMemoryFileSystem('app');
    app.seed({ [M]: extendingRoot(REV_A, ownNodes) });
    await openInSession(session, app);
    const files = await filesOf(await vendored(REV_A, 'First', extendingRoot(REV_A, ownNodes)));
    const p = setHandedBaseline(session, files);
    session.dispose();
    await p;
    expect(diffOf(session).handed).toBeNull();
  });
});
