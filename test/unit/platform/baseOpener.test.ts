import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { BaseAccess } from '@/platform/baseOpener';

const tauriExists = vi.hoisted(() => vi.fn());
const tauriRoots = vi.hoisted(() => [] as string[]);
const handleStoreMock = vi.hoisted(() => ({
  getHandle: vi.fn(),
  requestHandlePermission: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({ homeDir: async () => '/Users/me' }));
vi.mock('@/platform/tauriFileSystem', () => ({
  TauriFileSystem: class {
    constructor(private root: string) {
      tauriRoots.push(root);
    }
    getPath() {
      return this.root;
    }
    getName() {
      return this.root.split('/').pop();
    }
    exists(p: string) {
      return tauriExists(this.root, p);
    }
  },
}));
vi.mock('@/platform/handleStore', () => handleStoreMock);

import { baseHandleKey, createBaseOpener } from '@/platform/baseOpener';

/** A directory handle backed by a nested tree of names; `main.yaml` presence is under `.archcanvas`. */
type Dir = FileSystemDirectoryHandle & { queryPermission: ReturnType<typeof vi.fn>; requestPermission: ReturnType<typeof vi.fn> };
function dirHandle(name: string, children: Record<string, Dir> = {}, files: string[] = []): Dir {
  const h: Record<string, unknown> = {
    kind: 'directory',
    name,
    queryPermission: vi.fn(async () => 'granted'),
    requestPermission: vi.fn(async () => 'granted'),
    getDirectoryHandle: vi.fn(async (n: string) => {
      const c = children[n];
      if (!c) throw Object.assign(new Error('nf'), { name: 'NotFoundError' });
      return c;
    }),
    getFileHandle: vi.fn(async (n: string) => {
      if (!files.includes(n)) throw Object.assign(new Error('nf'), { name: 'NotFoundError' });
      return { getFile: async () => new File(['x'], n) };
    }),
  };
  return h as unknown as Dir;
}
const project = (name: string) => dirHandle(name, { '.archcanvas': dirHandle('.archcanvas', {}, ['main.yaml']) });

function webFs(root: FileSystemDirectoryHandle) {
  return import('@/platform/webFileSystem').then(({ WebFileSystem }) => new WebFileSystem(root));
}

describe('baseOpener', () => {
  const recorded: Array<[string, string, BaseAccess]> = [];
  const record = (n: string, p: string, a: BaseAccess) => void recorded.push([n, p, a]);

  beforeEach(() => {
    recorded.length = 0;
    tauriRoots.length = 0;
    tauriExists.mockReset();
    handleStoreMock.getHandle.mockReset();
    handleStoreMock.requestHandlePermission.mockReset();
  });
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.unstubAllGlobals();
  });

  it('baseHandleKey is base:<opened>:<name>', () => {
    expect(baseHandleKey('/p/app', 'core')).toBe('base:/p/app:core');
  });

  describe('tauri', () => {
    const tauriFrom = () => {
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
      const from = new InMemoryFileSystem('app');
      from.getPath = () => '/Users/me/work/app';
      return from;
    };

    it('resolves ../core against the opened path and returns a filesystem when main.yaml exists', async () => {
      const from = tauriFrom();
      tauriExists.mockResolvedValue(true);
      const open = createBaseOpener({ openedFs: from, openedKey: '/Users/me/work/app', record });
      const fs = await open({ name: 'core', declaredPath: '../core', from });
      expect(fs?.getPath()).toBe('/Users/me/work/core');
      expect(tauriExists).toHaveBeenCalledWith('/Users/me/work/core', '.archcanvas/main.yaml');
      expect(recorded).toEqual([['core', '../core', { status: 'ok' }]]);
    });

    it('returns null and records unreachable outside $HOME', async () => {
      const from = tauriFrom();
      tauriExists.mockResolvedValue(true);
      const open = createBaseOpener({ openedFs: from, openedKey: 'k', record });
      expect(await open({ name: 'core', declaredPath: '../../../../etc/core', from })).toBeNull();
      expect(recorded[0][2].status).toBe('unreachable');
      expect(tauriRoots).toEqual([]);
    });

    it('returns null and records unreachable when main.yaml is missing', async () => {
      const from = tauriFrom();
      tauriExists.mockResolvedValue(false);
      const open = createBaseOpener({ openedFs: from, openedKey: 'k', record });
      expect(await open({ name: 'core', declaredPath: '../core', from })).toBeNull();
      expect(recorded[0][2].status).toBe('unreachable');
    });

    it('lets an override replace the declared path', async () => {
      const from = tauriFrom();
      tauriExists.mockResolvedValue(true);
      const open = createBaseOpener({ openedFs: from, openedKey: 'k', record });
      const fs = await open({ name: 'core', declaredPath: '../core', override: '/Users/me/other', from });
      expect(fs?.getPath()).toBe('/Users/me/other');
    });
  });

  describe('web', () => {
    it('resolves an in-folder path through the opened handle', async () => {
      const root = dirHandle('app', { vendor: dirHandle('vendor', { core: project('core') }) });
      const from = await webFs(root);
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      const fs = await open({ name: 'core', declaredPath: './vendor/core', from });
      expect(fs?.getName()).toBe('core');
      expect(recorded).toEqual([['core', './vendor/core', { status: 'ok' }]]);
      expect(handleStoreMock.getHandle).not.toHaveBeenCalled();
    });

    it('gives the same filesystem for the same folder, even through a new handle object', async () => {
      const same = (a: unknown, b: unknown) => (a as { name: string }).name === (b as { name: string }).name;
      const mk = (name: string) => {
        const h = dirHandle(name, { '.archcanvas': dirHandle('.archcanvas', {}, ['main.yaml']) });
        (h as unknown as { isSameEntry: unknown }).isSameEntry = async (o: unknown) => same(h, o);
        return h;
      };
      // Each descent returns a NEW handle object for the same folder, as a browser does.
      const root = dirHandle('app', {});
      (root as unknown as { getDirectoryHandle: unknown }).getDirectoryHandle = async (n: string) => mk(n);
      const from = await webFs(root);
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      const a = await open({ name: 'core', declaredPath: './core', from });
      const b = await open({ name: 'core', declaredPath: './core', from });
      expect(a).not.toBeNull();
      expect(b).toBe(a);
    });

    it('returns the stored handle when read permission is granted', async () => {
      const from = await webFs(dirHandle('app'));
      handleStoreMock.getHandle.mockResolvedValue(project('picked'));
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      const fs = await open({ name: 'core', declaredPath: '../core', from });
      expect(fs?.getName()).toBe('picked');
      expect(handleStoreMock.getHandle).toHaveBeenCalledWith('base:app:core');
    });

    it('records needs-folder with no stored handle', async () => {
      const from = await webFs(dirHandle('app'));
      handleStoreMock.getHandle.mockResolvedValue(null);
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      expect(await open({ name: 'core', declaredPath: '../core', from })).toBeNull();
      expect(recorded[0][2].status).toBe('needs-folder');
    });

    it('records needs-permission when the stored handle is not granted', async () => {
      const from = await webFs(dirHandle('app'));
      const h = project('picked');
      h.queryPermission.mockResolvedValue('prompt');
      handleStoreMock.getHandle.mockResolvedValue(h);
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      expect(await open({ name: 'core', declaredPath: '../core', from })).toBeNull();
      expect(recorded[0][2].status).toBe('needs-permission');
      expect(h.queryPermission).toHaveBeenCalledWith({ mode: 'read' });
    });

    it('records needs-folder when the stored folder holds no project', async () => {
      const from = await webFs(dirHandle('app'));
      handleStoreMock.getHandle.mockResolvedValue(dirHandle('empty'));
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      expect(await open({ name: 'core', declaredPath: '../core', from })).toBeNull();
      expect(recorded[0][2].status).toBe('needs-folder');
    });

    it('never calls showDirectoryPicker or requestPermission', async () => {
      const picker = vi.fn();
      vi.stubGlobal('showDirectoryPicker', picker);
      const from = await webFs(dirHandle('app'));
      const h = project('picked');
      h.queryPermission.mockResolvedValue('prompt');
      handleStoreMock.getHandle.mockResolvedValue(h);
      const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
      await open({ name: 'core', declaredPath: '../core', from });
      expect(picker).not.toHaveBeenCalled();
      expect(h.requestPermission).not.toHaveBeenCalled();
      expect(handleStoreMock.requestHandlePermission).not.toHaveBeenCalled();
    });
  });

  it('returns null on a platform with no way to open other folders', async () => {
    const from = new InMemoryFileSystem('app');
    const open = createBaseOpener({ openedFs: from, openedKey: 'app', record });
    expect(await open({ name: 'core', declaredPath: '../core', from })).toBeNull();
    expect(recorded[0][2].status).toBe('unreachable');
  });
});
