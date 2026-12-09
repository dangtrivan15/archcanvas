import { describe, it, expect, beforeEach, vi } from 'vitest';

const handles = vi.hoisted(() => ({
  getHandle: vi.fn(),
  storeHandle: vi.fn(),
  requestHandlePermission: vi.fn(),
}));
vi.mock('@/platform/handleStore', () => handles);

import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { useRegistryStore } from '@/store/registryStore';

const y = (d: Record<string, unknown>) => stringify(d);

function mem(name: string, files: Record<string, string>): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed(files);
  return fs;
}

const core = () =>
  mem('core', {
    '.archcanvas/main.yaml': y({
      apiVersion: 'v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'api', type: 'compute/service' },
        { id: 'db', type: 'data/database' },
      ],
    }),
  });

const cloud = () =>
  mem('cloud', {
    '.archcanvas/main.yaml': y({
      apiVersion: 'v1',
      extends: 'core',
      projects: { core: { path: 'core' } },
      nodes: [{ id: 'db', args: { engine: 'Postgres' } }, { id: 'gateway', add: true, type: 'compute/service' }],
    }),
  });

/** The opened project's root as fileStore holds it: extends `base`, declared at path `base`. */
function openedWith(base: string, extra: Record<string, unknown> = {}) {
  const fs = mem('app', {});
  const data = { apiVersion: 'v1', extends: base, projects: { [base]: { path: base } }, ...extra };
  useFileStore.setState({
    fs,
    status: 'loaded',
    project: {
      root: { filePath: '.archcanvas/main.yaml', data, doc: undefined },
      canvases: new Map(),
      byFile: new Map(),
      errors: [],
      extends: base,
    } as never,
  });
  return fs;
}

const pathOf = (entry: unknown) => (entry as { path: string }).path;
const nothing = async (): Promise<FileSystem> => {
  throw new Error('no project found there');
};
const opener = (byPath: Record<string, FileSystem>): ProjectOpener => async (p) => byPath[pathOf(p.entry)] ?? nothing();

describe('baseStore', () => {
  beforeEach(() => {
    useBaseStore.getState().setOpenerOverride(null);
    useBaseStore.getState().reset();
    Object.values(handles).forEach((m) => m.mockReset());
  });

  it('load resolves the base chain into canvases by id and sets ready', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    const p = useBaseStore.getState().load();
    expect(useBaseStore.getState().status).toBe('loading');
    await p;
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.baseName).toBe('core');
    expect(s.declaredPath).toBe('core');
    expect([...s.canvases.keys()]).toEqual([ROOT_CANVAS_KEY]);
    expect(s.canvases.get(ROOT_CANVAS_KEY)?.nodes?.map((n) => n.id)).toEqual(['api', 'db']);
    expect(s.chain.map((h) => h.name)).toEqual(['core']);
    expect(s.version).toBe(1);
  });


  it('a chain of three (core, cloud, onprem) loads cloud combined over core', async () => {
    openedWith('cloud');
    useBaseStore.getState().setOpenerOverride(opener({ cloud: cloud(), core: core() }));
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.chain.map((h) => h.name)).toEqual(['core', 'cloud']);
    const nodes = s.canvases.get(ROOT_CANVAS_KEY)?.nodes ?? [];
    expect(nodes.map((n) => n.id)).toEqual(['api', 'db', 'gateway']);
    expect((nodes.find((n) => n.id === 'db') as { args?: unknown }).args).toEqual({ engine: 'Postgres' });
  });

  it('issues from the immediate base are tagged with its name', async () => {
    const badCloud = mem('cloud', {
      '.archcanvas/main.yaml': y({
        apiVersion: 'v1',
        extends: 'core',
        projects: { core: { path: 'core' } },
        nodes: [{ id: 'ghost', args: { a: 1 } }],
      }),
    });
    openedWith('cloud');
    useBaseStore.getState().setOpenerOverride(opener({ cloud: badCloud, core: core() }));
    await useBaseStore.getState().load();
    const { issues } = useBaseStore.getState();
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.project === 'cloud')).toBe(true);
  });

  it('an opener that finds nothing sets failed, with no canvases', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(nothing);
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.canvases.size).toBe(0);
    expect(s.message).toBeTruthy();
  });

  it('a path that is not a string sets failed with the entry problem', async () => {
    openedWith('core', { projects: { core: { path: 5 } } });
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect([s.status, s.message]).toEqual(['failed', 'projects.core needs path: <folder>']);
  });

  /** A web-like opened folder whose base lives outside it, so only a stored handle can reach it. */
  function webOpened() {
    const fs = openedWith('core', { projects: { core: { path: '../core' } } });
    (fs as unknown as { getRootHandle: () => unknown }).getRootHandle = () => ({});
    return fs;
  }
  const folder = (name: string, withMain = true) =>
    ({
      name,
      queryPermission: vi.fn(async () => 'granted'),
      getDirectoryHandle: vi.fn(async () => ({})),
      getFileHandle: vi.fn(async () => {
        if (!withMain) throw Object.assign(new Error('nf'), { name: 'NotFoundError' });
        return {};
      }),
    }) as unknown as FileSystemDirectoryHandle;

  it('the default web opener with no stored handle sets needs-folder', async () => {
    webOpened();
    handles.getHandle.mockResolvedValue(null);
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('needs-folder');
    expect(s.baseName).toBe('core');
    expect(s.declaredPath).toBe('../core');
    expect(s.canvases.size).toBe(0);
  });

  it('a stored handle that is not granted sets needs-permission', async () => {
    webOpened();
    const h = folder('core');
    (h as unknown as { queryPermission: unknown }).queryPermission = vi.fn(async () => 'prompt');
    handles.getHandle.mockResolvedValue(h);
    await useBaseStore.getState().load();
    expect(useBaseStore.getState().status).toBe('needs-permission');
  });

  it('allowAccess requests read permission, then loads', async () => {
    webOpened();
    const h = folder('core');
    handles.getHandle.mockResolvedValue(h);
    handles.requestHandlePermission.mockResolvedValue('granted');
    useBaseStore.getState().setOpenerOverride(opener({ '../core': core() }));
    await useBaseStore.getState().allowAccess('core');
    expect(handles.requestHandlePermission).toHaveBeenCalledWith(h, 'read');
    expect(useBaseStore.getState().status).toBe('ready');
  });

  it('chooseFolder with a folder that holds no project sets a message and stores nothing', async () => {
    webOpened();
    vi.stubGlobal('showDirectoryPicker', vi.fn(async () => folder('wrong', false)));
    await useBaseStore.getState().chooseFolder('core');
    expect(handles.storeHandle).not.toHaveBeenCalled();
    expect(useBaseStore.getState().message).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('a cancelled picker clears an earlier refusal message, and a refusal names the base', async () => {
    webOpened();
    vi.stubGlobal('showDirectoryPicker', vi.fn(async () => folder('wrong', false)));
    await useBaseStore.getState().chooseFolder('core');
    expect(useBaseStore.getState().message).toContain('(core)');
    vi.stubGlobal('showDirectoryPicker', vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); }));
    await useBaseStore.getState().chooseFolder('core');
    expect(useBaseStore.getState().message).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('chooseFolder with a loadable project stores the handle under the base key and loads', async () => {
    webOpened();
    const text = y({ apiVersion: 'v1', project: { name: 'Core' }, nodes: [{ id: 'api', type: 'compute/service' }] });
    const main = { getFile: async () => new File([text], 'main.yaml') };
    const archDir = { getFileHandle: async () => main };
    const picked = { name: 'core', getDirectoryHandle: async () => archDir } as unknown as FileSystemDirectoryHandle;
    vi.stubGlobal('showDirectoryPicker', vi.fn(async () => picked));
    handles.storeHandle.mockResolvedValue(undefined);
    useBaseStore.getState().setOpenerOverride(opener({ '../core': core() }));
    await useBaseStore.getState().chooseFolder('core');
    expect(handles.storeHandle).toHaveBeenCalledWith('base:app:core', picked);
    expect(useBaseStore.getState().status).toBe('ready');
    vi.unstubAllGlobals();
  });

  it('a base whose main.yaml fails sets failed with a message', async () => {
    openedWith('core');
    const broken = mem('core', { '.archcanvas/main.yaml': ': : not yaml [' });
    useBaseStore.getState().setOpenerOverride(opener({ core: broken }));
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.message).toBeTruthy();
    expect(s.canvases.size).toBe(0);
  });

  it('reset clears everything', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    await useBaseStore.getState().load();
    useBaseStore.getState().reset();
    const s = useBaseStore.getState();
    expect(s.status).toBe('idle');
    expect(s.canvases.size).toBe(0);
    expect(s.chain).toEqual([]);
    expect(s.issues).toEqual([]);
    expect(s.version).toBe(0);
    expect(s.baseName).toBeUndefined();
    expect(s.message).toBeUndefined();
  });

  it('a load that finishes after a reset is dropped', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    const p = useBaseStore.getState().load();
    useBaseStore.getState().reset();
    await p;
    expect(useBaseStore.getState().status).toBe('idle');
    expect(useBaseStore.getState().canvases.size).toBe(0);
  });

  it('reload bumps version', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    await useBaseStore.getState().load();
    await useBaseStore.getState().reload();
    expect(useBaseStore.getState().version).toBe(2);
    expect(useBaseStore.getState().status).toBe('ready');
  });

  it('a failed reload keeps nothing partial', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    await useBaseStore.getState().load();
    useBaseStore.getState().setOpenerOverride(nothing);
    await useBaseStore.getState().reload();
    expect(useBaseStore.getState().status).toBe('failed');
    expect(useBaseStore.getState().canvases.size).toBe(0);
  });

  it('exposes itself on window for e2e tests', () => {
    expect((window as unknown as Record<string, unknown>).__archcanvas_baseStore__).toBe(useBaseStore);
  });

  describe('openers see real filesystems', () => {
    it('hands the opener the original filesystem as `from`, and chain holds originals', async () => {
      const coreFs = core();
      const mid = mem('mid', {
        '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [] }),
      });
      openedWith('mid');
      const froms: FileSystem[] = [];
      useBaseStore.getState().setOpenerOverride(async ({ entry, from }) => {
        froms.push(from);
        return pathOf(entry) === 'mid' ? mid : pathOf(entry) === 'core' ? coreFs : nothing();
      });
      await useBaseStore.getState().load();
      expect(useBaseStore.getState().status).toBe('ready');
      expect(froms[1]).toBe(mid);
      expect(useBaseStore.getState().chain.map((h) => h.fs)).toEqual([coreFs, mid]);
    });
  });

  it('a base\'s stale official copy does not replace a newer built-in in the inherited types', async () => {
    const stale = [
      'kind: NodeDef', 'apiVersion: v1', 'metadata:', '  name: auth-provider', '  namespace: security',
      '  version: 1.0.0', '  displayName: Old', '  description: stale', '  icon: Shield', '  shape: octagon', 'spec: {}', '',
    ].join('\n');
    const withStale = mem('core', {
      '.archcanvas/main.yaml': y({ apiVersion: 'v1', project: { name: 'Core' }, nodes: [] }),
      '.archcanvas/nodedefs/auth-provider.yaml': stale,
      '.archcanvas/registry.lock.yaml': y({
        lockfileVersion: 1,
        resolvedAt: '2026-01-01T00:00:00.000Z',
        entries: { 'security/auth-provider': { version: '1.0.0', source: 'remote-official' } },
      }),
    });
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: withStale }));
    await useBaseStore.getState().load();
    const { inherited } = useRegistryStore.getState();
    expect(inherited.has('security/auth-provider')).toBe(false);
    const { registry } = createRegistry(new Map([...loadBuiltins(), ...inherited]), new Map());
    expect(registry.resolve('security/auth-provider')?.metadata.version).toBe('1.1.0');
    expect(registry.resolve('security/auth-provider')?.metadata.tags).toContain('trust-enforcer');
  });
});
