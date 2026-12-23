import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { createSession, defaultSession, type Session } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useBaseStore } from '@/store/baseStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
  defaultSession().base.getState().setOpenerOverride(null);
  defaultSession().base.getState().reset();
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

/** The file store is still the default session's in this task: it holds an extending project that every session's base load reads. */
function openedExtending(): void {
  useFileStore.setState({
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
    openedExtending();
    const a = make();
    const b = make();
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
    openedExtending();
    const a = make();
    const b = make();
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
    openedExtending();
    const a = make();
    const b = make();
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
  it('graph edits write their own session\'s history', async () => {
    // The file store is still the default session's in this task, so the project opens through it.
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'G' }, nodes: [{ id: 'seed', type: 'compute/service' }] }),
    });
    await useFileStore.getState().openProject(memorySource(fs));
    await useRegistryStore.getState().initialize();
    const other = make();

    const result = defaultSession().graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n', type: 'compute/service' });

    expect(result).toMatchObject({ ok: true });
    expect(defaultSession().history.getState().canUndo).toBe(true);
    expect(other.history.getState().canUndo).toBe(false);

    const second = make();
    second.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'm', type: 'compute/service' });
    expect(second.history.getState().canUndo).toBe(true);
    expect(other.history.getState().canUndo).toBe(false);
  });

  it('keeps the module hooks bound to the default session', () => {
    expect(useBaseStore.getState()).toBe(defaultSession().base.getState());
  });
});
