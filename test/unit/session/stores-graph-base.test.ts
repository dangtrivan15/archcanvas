import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { stringify } from 'yaml';
import { createSession, defaultSession, type Session } from '@/session';
import { useBaseStore } from '@/store/baseStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { createTestSession } from '../../helpers/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
  session.base.getState().setOpenerOverride(null);
  session.base.getState().reset();
});

const y = (d: Record<string, unknown>) => stringify(d);

function core(): FileSystem {
  const fs = new InMemoryFileSystem('core');
  fs.seed({
    'archcanvas/main.yaml': y({
      apiVersion: 'archcanvas/v1',
      project: { name: 'Core' },
      nodes: [{ id: 'api', type: 'compute/service' }],
    }),
  });
  return fs;
}

/** Each given session's file store holds an extending project, which that session's base load reads. */
function openedExtending(...targets: Session[]): void {
  for (const target of targets) target.file.setState({
    fs: new InMemoryFileSystem('app'),
    status: 'loaded',
    project: {
      root: {
        filePath: 'archcanvas/main.yaml',
        data: { apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } } },
      },
      canvases: new Map(),
      byFile: new Map(),
      errors: [],
      extends: 'core',
    } as never,
  });
}

/** An opener that waits for `release()` before answering. */
function held(): { opener: ProjectOpener; release: () => void; calls: () => number } {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let n = 0;
  return {
    opener: async () => {
      n++;
      await gate;
      return core();
    },
    release,
    calls: () => n,
  };
}

describe('base store', () => {
  it('an opener override is per session', async () => {
    const a = make();
    const b = make();
    openedExtending(a, b);
    const fake = vi.fn(async () => core());
    a.base.getState().setOpenerOverride(fake);
    // b has no override: its load goes through the real pin opener and fails on the undeclared path.
    await b.base.getState().load();

    expect(fake).not.toHaveBeenCalled();
    expect(b.base.getState().status).not.toBe('ready');

    await a.base.getState().load();
    expect(fake).toHaveBeenCalled();
    expect(a.base.getState().status).toBe('ready');
  });

  it('dispose drops a base load that resolves later', async () => {
    const a = make();
    const b = make();
    openedExtending(a, b);
    const ha = held();
    const hb = held();
    a.base.getState().setOpenerOverride(ha.opener);
    b.base.getState().setOpenerOverride(hb.opener);

    const loadA = a.base.getState().load();
    const loadB = b.base.getState().load();
    a.dispose();
    ha.release();
    hb.release();
    await Promise.all([loadA, loadB]);

    expect(ha.calls()).toBe(1);
    expect(a.base.getState().status).not.toBe('ready');
    expect(a.base.getState().canvases.size).toBe(0);
    expect(b.base.getState().status).toBe('ready');
    expect([...b.base.getState().canvases.keys()]).toEqual([ROOT_CANVAS_KEY]);
  });

  it('reset bumps the generation per session', async () => {
    const a = make();
    const b = make();
    openedExtending(a, b);
    const ha = held();
    const hb = held();
    a.base.getState().setOpenerOverride(ha.opener);
    b.base.getState().setOpenerOverride(hb.opener);

    const loadA = a.base.getState().load();
    const loadB = b.base.getState().load();
    a.base.getState().reset();
    ha.release();
    hb.release();
    await Promise.all([loadA, loadB]);

    expect(a.base.getState().status).toBe('idle');
    expect(b.base.getState().status).toBe('ready');
  });
});

describe('graph store', () => {
  it('graph edits change their own session\'s project and history only', async () => {
    const seeded = (name: string) => {
      const fs = new InMemoryFileSystem(name);
      fs.seed({
        'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name }, nodes: [{ id: 'seed', type: 'compute/service' }] }),
      });
      return fs;
    };
    const a = make();
    const b = make();
    await a.file.getState().openProject(memorySource(seeded('A')));
    await b.file.getState().openProject(memorySource(seeded('B')));
    await session.types.getState().initialize();
    const nodeIds = (s: Session) => s.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes?.map((n) => n.id);

    const result = a.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });

    expect(result).toMatchObject({ ok: true });
    expect(nodeIds(a)).toEqual(['seed', 'n']);
    expect(a.history.getState().canUndo).toBe(true);
    expect(nodeIds(b)).toEqual(['seed']);
    expect(b.history.getState().canUndo).toBe(false);
    expect(b.file.getState().dirtyCanvases.size).toBe(0);

    b.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'm', type: 'compute/service' });
    expect(nodeIds(b)).toEqual(['seed', 'm']);
    expect(nodeIds(a)).toEqual(['seed', 'n']);
  });

  it('keeps the module hooks bound to the default session', () => {
    expect(useBaseStore.getState()).toBe(defaultSession().base.getState());
  });
});

describe('base load refreshes its own diff', () => {
  const settle = () => new Promise<void>((r) => setTimeout(r, 0));

  it('a base load in one session recomputes that session\'s diff only', async () => {
    const a = make();
    const b = make();
    openedExtending(a, b);
    a.base.getState().setOpenerOverride(async () => core());
    const recomputeA = vi.spyOn(a.diff.getState(), 'recompute');
    const recomputeB = vi.spyOn(b.diff.getState(), 'recompute');

    await a.base.getState().load();
    await settle();

    expect(recomputeA).toHaveBeenCalled();
    expect(recomputeB).not.toHaveBeenCalled();
  });

  it('a refresh pending at dispose does not recompute', async () => {
    const a = make();
    openedExtending(a);
    a.base.getState().setOpenerOverride(async () => core());
    const recomputeA = vi.spyOn(a.diff.getState(), 'recompute');

    // Dispose in the same tick the load applies its result, before the queued refresh runs.
    const stop = a.base.subscribe((s) => {
      if (s.status === 'ready') a.dispose();
    });
    await a.base.getState().load();
    stop();
    await settle();

    expect(a.disposed).toBe(true);
    expect(recomputeA).not.toHaveBeenCalled();
  });
});
