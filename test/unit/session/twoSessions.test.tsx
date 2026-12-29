import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { stringify } from 'yaml';
import { SessionProvider, startSessionWatchers, useSession, type Session, type SessionStores } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { useNavigationStore } from '@/store/navigationStore';
import { useProjectWritable } from '@/store/editGate';
import { viewOf } from '@/store/combinedCanvas';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { Canvas } from '@/types';
import { createTestSession, openInSession } from '../../helpers/session';

// The proof that two sessions on one page share nothing: each test opens two real projects in two sessions, acts on
// one, and checks that the session it acted on changed before it checks that the other did not.

afterEach(() => {
  vi.useRealTimers();
});

const MAIN = 'archcanvas/main.yaml';
const yaml = (data: object) => stringify(data);
const service = (id: string) => ({ id, type: 'compute/service' });

/** The shop's root: `api`, and the subsystem `orders`; `extra` nodes are added after them. */
const shopMain = (...extra: object[]) =>
  yaml({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [service('api'), { id: 'orders', ref: 'orders.yaml' }, ...extra] });

/** One project's files. Opening it twice gives two copies of one project, with the same canvas ids. */
const SHOP = {
  [MAIN]: shopMain(),
  'archcanvas/orders.yaml': yaml({ id: 'orders', type: 'compute/service', nodes: [{ id: 'queue', type: 'messaging/message-queue' }] }),
};

/** The node ids of a session's canvas, as its own files hold them. */
const ids = (s: Session, canvasId = ROOT_CANVAS_KEY) => s.file.getState().getCanvas(canvasId)?.data.nodes?.map((n) => n.id);

/** Each session store's key: a key added to the session without one here fails typecheck. */
const STORE_KEYS = Object.keys({
  tool: true, clipboard: true, pinAction: true, nodeSize: true, placement: true, validation: true, zoneDialog: true, jobDialog: true,
  diff: true, history: true, navigation: true, canvas: true, graph: true, base: true, diskSync: true, file: true, types: true,
} satisfies Record<keyof SessionStores, true>) as (keyof SessionStores)[];

describe('two sessions on one page', () => {
  it('two copies of one project, with the same canvas ids: an edit in one leaves the other alone; undo and redo are per session', async () => {
    const a = createTestSession();
    const b = createTestSession();
    await openInSession(a, SHOP);
    await openInSession(b, SHOP);
    expect([...a.file.getState().project!.canvases.keys()]).toEqual([ROOT_CANVAS_KEY, 'orders']);
    expect([...b.file.getState().project!.canvases.keys()]).toEqual([ROOT_CANVAS_KEY, 'orders']);

    expect(a.graph.getState().addNode(ROOT_CANVAS_KEY, service('n'))).toMatchObject({ ok: true });
    expect(ids(a)).toEqual(['api', 'orders', 'n']);
    expect(a.history.getState().canUndo).toBe(true);
    expect(ids(b)).toEqual(['api', 'orders']);
    expect(b.history.getState().canUndo).toBe(false);
    expect(b.file.getState().dirtyCanvases.size).toBe(0);

    expect(b.graph.getState().addNode('orders', service('m'))).toMatchObject({ ok: true });
    expect(ids(b, 'orders')).toEqual(['queue', 'm']);
    expect(ids(a, 'orders')).toEqual(['queue']);

    a.history.getState().undo();
    expect(ids(a)).toEqual(['api', 'orders']);
    expect(a.history.getState().canRedo).toBe(true);
    expect(ids(b, 'orders')).toEqual(['queue', 'm']);
    expect(b.history.getState()).toMatchObject({ canUndo: true, canRedo: false });

    a.history.getState().redo();
    expect(ids(a)).toEqual(['api', 'orders', 'n']);
    expect(ids(b)).toEqual(['api', 'orders']);
    expect(b.history.getState().canRedo).toBe(false);

    b.history.getState().undo();
    expect(ids(b, 'orders')).toEqual(['queue']);
    expect(b.history.getState().canRedo).toBe(true);
    expect(ids(a)).toEqual(['api', 'orders', 'n']);
    expect(a.history.getState()).toMatchObject({ canUndo: true, canRedo: false });
  });

  describe('A extends X while B extends Y', () => {
    /** A base whose root holds one node, `id`. */
    function base(id: string): FileSystem {
      const fs = new InMemoryFileSystem('core');
      fs.seed({ [MAIN]: yaml({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [service(id)] }) });
      return fs;
    }

    /** An opener that answers with `make()` once `release()` is called. */
    function held(make: () => FileSystem): { opener: ProjectOpener; release: () => void; calls: () => number } {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let n = 0;
      return {
        opener: async () => {
          n++;
          await gate;
          return make();
        },
        release,
        calls: () => n,
      };
    }

    /** A project that extends the one it names `core`, and adds `own`. Which project that is, the session's opener says. */
    const extending = (own: string) => ({
      [MAIN]: yaml({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ ...service(own), add: true }] }),
    });
    const baseIds = (s: Session) => s.base.getState().canvases.get(ROOT_CANVAS_KEY)?.nodes?.map((n) => n.id);
    const shown = (s: Session) => viewOf(s, ROOT_CANVAS_KEY)?.nodes?.map((n) => n.id).sort();

    it('each loads its own base, whichever answers first', async () => {
      const x = held(() => base('from-x'));
      const y = held(() => base('from-y'));
      const a = createTestSession({ openBase: x.opener });
      const b = createTestSession({ openBase: y.opener });
      await openInSession(a, extending('own-a'));
      await openInSession(b, extending('own-b'));
      await vi.waitFor(() => expect([x.calls(), y.calls()]).toEqual([1, 1]));
      expect(a.base.getState().status).toBe('loading');
      expect(b.base.getState().status).toBe('loading');

      y.release();
      await vi.waitFor(() => expect(b.base.getState().status).toBe('ready'));
      expect(baseIds(b)).toEqual(['from-y']);
      expect(shown(b)).toEqual(['from-y', 'own-b']);
      expect(a.base.getState().status).toBe('loading');
      expect(a.base.getState().canvases.size).toBe(0);
      expect(shown(a)).toEqual(['own-a']);

      x.release();
      await vi.waitFor(() => expect(a.base.getState().status).toBe('ready'));
      expect(baseIds(a)).toEqual(['from-x']);
      expect(shown(a)).toEqual(['from-x', 'own-a']);
      expect(baseIds(b)).toEqual(['from-y']);
      expect(shown(b)).toEqual(['from-y', 'own-b']);
      expect([x.calls(), y.calls()]).toEqual([1, 1]);
    });
  });

  it('validation reports are per session', async () => {
    const a = createTestSession();
    const b = createTestSession();
    // A database with no backup gets findings; so does a service with no health check.
    await openInSession(a, { [MAIN]: yaml({ apiVersion: 'archcanvas/v1', project: { name: 'A' }, nodes: [{ id: 'db', type: 'data/database' }] }) });
    await openInSession(b, { [MAIN]: yaml({ apiVersion: 'archcanvas/v1', project: { name: 'B' }, nodes: [service('api')] }) });
    /** The nodes a session's last report flags. */
    const flagged = (s: Session) => [...new Set(s.validation.getState().report?.findings.map((f) => f.nodeId))];

    const reportA = a.validation.getState().runValidation();
    expect(flagged(a)).toEqual(['db']);
    expect(b.validation.getState().report).toBeNull();

    b.validation.getState().runValidation();
    expect(flagged(b)).toEqual(['api']);
    expect(a.validation.getState().report).toBe(reportA);
    expect(flagged(a)).toEqual(['db']);
  });

  it('diff baselines are per session', async () => {
    const a = createTestSession();
    const b = createTestSession();
    await openInSession(a, SHOP);
    await openInSession(b, SHOP);
    const root = (...nodes: object[]) => new Map([[ROOT_CANVAS_KEY, { nodes } as Canvas]]);
    const status = (s: Session, node: string) => s.diff.getState().getNodeStatus(ROOT_CANVAS_KEY, node);
    // A compares against a revision without `orders`; B against one that also had `cache`.
    const baselineA = root(service('api'));
    const baselineB = root(service('api'), { id: 'orders', ref: 'orders.yaml' }, service('cache'));

    a.diff.getState().computeFromCanvases(baselineA);
    expect(a.diff.getState().baselineOwn).toBe(baselineA);
    expect(status(a, 'orders')).toBe('added');
    expect(b.diff.getState()).toMatchObject({ enabled: false, baselineOwn: new Map() });

    b.diff.getState().computeFromCanvases(baselineB);
    expect(b.diff.getState().baselineOwn).toBe(baselineB);
    expect(status(b, 'cache')).toBe('removed');
    expect(status(b, 'orders')).toBeUndefined();
    expect(a.diff.getState().baselineOwn).toBe(baselineA);
    expect(status(a, 'orders')).toBe('added');
    expect(status(a, 'cache')).toBeUndefined();

    // A recompute starts from the session's own baseline and its own project.
    a.graph.getState().addNode(ROOT_CANVAS_KEY, service('n'));
    a.diff.getState().recompute();
    expect(status(a, 'n')).toBe('added');
    expect(b.diff.getState().baselineOwn).toBe(baselineB);
    expect(status(b, 'n')).toBeUndefined();
  });

  describe('with fake timers, each session watching its own copy of the shop', () => {
    /** A and B, each with its own copy of the shop open and its watchers started, as the shell starts them. */
    async function watchedCopies() {
      vi.useFakeTimers();
      const a = createTestSession();
      const b = createTestSession();
      startSessionWatchers(a);
      startSessionWatchers(b);
      const fsA = await openInSession(a, SHOP);
      const fsB = await openInSession(b, SHOP);
      return { a, b, fsA, fsB };
    }

    /** Spies on each way a watcher reads `fs`; returns the number of reads since the last `clear`. */
    function reads(fs: InMemoryFileSystem) {
      const spies = (['exists', 'readFile', 'listEntries', 'listFiles', 'stat'] as const).map((m) => vi.spyOn(fs, m));
      return {
        count: () => spies.reduce((n, s) => n + s.mock.calls.length, 0),
        clear: () => spies.forEach((s) => s.mockClear()),
      };
    }

    /** Another tool adds `id` to the shop's root on disk. */
    const outsideEdit = (fs: InMemoryFileSystem, id: string) => fs.writeFile(MAIN, shopMain({ id, type: 'data/database' }));

    // The poll at 3000 ms finds the change, and the batch lands after the settle polls 500 ms apart.
    const POLL_AND_SETTLE = 4500;

    it('an outside edit to A\'s folder reaches A only', async () => {
      const { a, b, fsA } = await watchedCopies();
      const projectB = b.file.getState().project;

      await outsideEdit(fsA, 'outside');
      await vi.advanceTimersByTimeAsync(POLL_AND_SETTLE);

      expect(ids(a)).toEqual(['api', 'orders', 'outside']);
      expect(b.file.getState().project).toBe(projectB);
      expect(ids(b)).toEqual(['api', 'orders']);
      expect(b.diskSync.getState().conflicts.size).toBe(0);
    });

    it('after A.dispose(), A\'s folder is not read again and A\'s stores stay; B still watches, validates and saves to its own folder', async () => {
      const { a, b, fsA, fsB } = await watchedCopies();
      const readsA = reads(fsA);
      await vi.advanceTimersByTimeAsync(POLL_AND_SETTLE);
      // Positive control: A's watcher reads A's folder while A lives.
      expect(readsA.count()).toBeGreaterThan(0);

      a.dispose();
      const before = { project: a.file.getState().project, report: a.validation.getState().report, sync: a.diskSync.getState() };
      await outsideEdit(fsA, 'outside');
      await outsideEdit(fsB, 'outside');
      readsA.clear();
      await vi.advanceTimersByTimeAsync(POLL_AND_SETTLE + 1000);

      // B picks up its outside edit, and validates what it now holds: the new database has no backup.
      expect(ids(b)).toEqual(['api', 'orders', 'outside']);
      expect(b.validation.getState().report?.findings.map((f) => f.nodeId)).toContain('outside');
      // B saves to its own folder.
      expect(b.graph.getState().addNode(ROOT_CANVAS_KEY, service('saved'))).toMatchObject({ ok: true });
      await b.file.getState().save();
      expect(await fsB.readFile(MAIN)).toContain('saved');

      expect(readsA.count()).toBe(0);
      expect(a.file.getState().project).toBe(before.project);
      expect(a.validation.getState().report).toBe(before.report);
      expect(a.diskSync.getState()).toBe(before.sync);
      expect(await fsA.readFile(MAIN)).not.toContain('saved');
    });
  });

  it('dispose() twice is harmless, with all 16 stores built, watchers started and a project open', async () => {
    vi.useFakeTimers();
    const s = createTestSession();
    startSessionWatchers(s);
    const fs = await openInSession(s, SHOP);
    expect(STORE_KEYS).toHaveLength(17);
    for (const key of STORE_KEYS) expect(s[key].getState(), key).toBeDefined();
    const cleanup = vi.fn();
    s.own(cleanup);
    const polls = vi.spyOn(fs, 'exists');
    await vi.advanceTimersByTimeAsync(3500);
    // Positive control: the watcher polls the folder while the session lives.
    expect(polls).toHaveBeenCalled();
    const project = s.file.getState().project;

    expect(() => s.dispose()).not.toThrow();
    expect(() => s.dispose()).not.toThrow();

    expect(s.disposed).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(1);
    await fs.writeFile(MAIN, shopMain(service('outside')));
    polls.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls).not.toHaveBeenCalled();
    expect(s.file.getState().project).toBe(project);
    expect(s.canEdit()).toEqual({ ok: false, reason: 'project-view-only' });
  });
});

describe('two session trees on one page', () => {
  /** Renders per tree, by the tree's name. */
  let renders: Record<string, number>;

  /** What one tree shows of its session: the project, the root's node count, the canvas on screen and writability. */
  function Probe({ name }: { name: string }) {
    renders[name] = (renders[name] ?? 0) + 1;
    const session = useSession();
    const project = useFileStore((s) => s.project?.root.data.project?.name);
    const nodes = useFileStore((s) => s.project?.root.data.nodes?.length ?? 0);
    const canvas = useNavigationStore((s) => s.currentCanvasId);
    const writable = useProjectWritable();
    return (
      <div>
        <span data-testid={`${name}-shows`}>{`${project} ${nodes} ${canvas} ${writable ? 'writable' : 'view-only'}`}</span>
        <button onClick={() => session.graph.getState().addNode(ROOT_CANVAS_KEY, service(`added-in-${name}`))}>add in {name}</button>
      </div>
    );
  }

  function renderTrees(a: Session, b: Session) {
    renders = {};
    render(
      <>
        <SessionProvider session={a}>
          <Probe name="a" />
        </SessionProvider>
        <SessionProvider session={b}>
          <Probe name="b" />
        </SessionProvider>
      </>,
    );
  }
  const shows = (name: string) => screen.getByTestId(`${name}-shows`).textContent;
  const named = (name: string) => ({ [MAIN]: yaml({ apiVersion: 'archcanvas/v1', project: { name }, nodes: [service('api')] }) });

  it('each tree shows its own project, and an edit through one re-renders only that tree', async () => {
    const a = createTestSession();
    const b = createTestSession();
    await openInSession(a, named('Alpha'));
    await openInSession(b, named('Beta'));
    renderTrees(a, b);
    expect(shows('a')).toBe(`Alpha 1 ${ROOT_CANVAS_KEY} writable`);
    expect(shows('b')).toBe(`Beta 1 ${ROOT_CANVAS_KEY} writable`);
    const rendersB = renders.b;

    fireEvent.click(screen.getByRole('button', { name: 'add in a' }));

    expect(shows('a')).toBe(`Alpha 2 ${ROOT_CANVAS_KEY} writable`);
    expect(ids(a)).toEqual(['api', 'added-in-a']);
    expect(shows('b')).toBe(`Beta 1 ${ROOT_CANVAS_KEY} writable`);
    expect(ids(b)).toEqual(['api']);
    expect(renders.b).toBe(rendersB);

    // And the other way round: B's edit re-renders B's tree only.
    const rendersA = renders.a;
    fireEvent.click(screen.getByRole('button', { name: 'add in b' }));
    expect(shows('b')).toBe(`Beta 2 ${ROOT_CANVAS_KEY} writable`);
    expect(shows('a')).toBe(`Alpha 2 ${ROOT_CANVAS_KEY} writable`);
    expect(renders.a).toBe(rendersA);
  });

  it('a view-only tree and a writable tree each answer their own useProjectWritable', async () => {
    const a = createTestSession();
    const b = createTestSession();
    await openInSession(a, named('Alpha'), { viewOnly: true });
    await openInSession(b, named('Beta'));
    renderTrees(a, b);
    expect(shows('a')).toBe(`Alpha 1 ${ROOT_CANVAS_KEY} view-only`);
    expect(shows('b')).toBe(`Beta 1 ${ROOT_CANVAS_KEY} writable`);

    // Each answer follows its own session's source: B turns view-only, then A turns writable.
    const rendersA = renders.a;
    act(() => b.file.setState({ source: { ...b.file.getState().source!, capabilities: { write: false, watch: false } } }));
    expect(shows('b')).toBe(`Beta 1 ${ROOT_CANVAS_KEY} view-only`);
    expect(shows('a')).toBe(`Alpha 1 ${ROOT_CANVAS_KEY} view-only`);
    expect(renders.a).toBe(rendersA);

    const rendersB = renders.b;
    act(() => a.file.setState({ source: memorySource(new InMemoryFileSystem('Alpha')) }));
    expect(shows('a')).toBe(`Alpha 1 ${ROOT_CANVAS_KEY} writable`);
    expect(shows('b')).toBe(`Beta 1 ${ROOT_CANVAS_KEY} view-only`);
    expect(renders.b).toBe(rendersB);
  });
});
