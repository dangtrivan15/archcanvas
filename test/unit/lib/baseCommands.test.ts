import { describe, it, expect, vi, beforeEach } from 'vitest';

const handles = vi.hoisted(() => ({ storeHandle: vi.fn(), getHandle: vi.fn() }));
vi.mock('@/platform/handleStore', () => handles);

import { openBaseProject, immediateBase, canChangeBaseFolder } from '@/lib/baseCommands';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

describe('base commands', () => {
  const openRecent = vi.fn();
  beforeEach(() => {
    openRecent.mockReset();
    handles.storeHandle.mockReset();
    handles.getHandle.mockReset();
    useFileStore.setState({ fs: new InMemoryFileSystem('app') } as never);
    useFileStore.setState({ openRecent } as never);
  });

  it('the immediate base is the last of the chain, and only once ready', () => {
    const outer = new InMemoryFileSystem('outer');
    const inner = new InMemoryFileSystem('inner');
    useBaseStore.setState({ status: 'ready', chain: [{ name: 'outer', fs: outer }, { name: 'inner', fs: inner }] });
    expect(immediateBase()?.name).toBe('inner');
    useBaseStore.setState({ status: 'needs-folder' });
    expect(immediateBase()).toBeUndefined();
  });

  it('opens the immediate base the way Recent projects opens a folder', async () => {
    const fs = new InMemoryFileSystem('core') as InMemoryFileSystem & { getRootHandle(): unknown };
    const handle = {};
    fs.getRootHandle = () => handle;
    useBaseStore.setState({ status: 'ready', chain: [{ name: 'core', fs }] });
    await openBaseProject();
    expect(handles.storeHandle).toHaveBeenCalledWith('open-base:app:core', handle);
    expect(openRecent).toHaveBeenCalledWith('open-base:app:core');
  });

  it('never writes into the Recent projects key space', async () => {
    const fs = new InMemoryFileSystem('core') as InMemoryFileSystem & { getRootHandle(): unknown };
    fs.getRootHandle = () => ({});
    useBaseStore.setState({ status: 'ready', baseName: 'core', chain: [{ name: 'core', fs }] });
    await openBaseProject();
    expect(handles.storeHandle.mock.calls.every(([key]) => key !== 'core')).toBe(true);
    expect(openRecent).not.toHaveBeenCalledWith('core');
  });

  it('reuses the base\'s own stored handle key when it exists', async () => {
    const fs = new InMemoryFileSystem('core') as InMemoryFileSystem & { getRootHandle(): unknown };
    fs.getRootHandle = () => ({});
    handles.getHandle.mockResolvedValue({});
    useBaseStore.setState({ status: 'ready', baseName: 'core', chain: [{ name: 'core', fs }] });
    await openBaseProject();
    expect(handles.storeHandle).not.toHaveBeenCalled();
    expect(openRecent).toHaveBeenCalledWith('base:app:core');
  });

  it('a failing handle store does not reject', async () => {
    const fs = new InMemoryFileSystem('core') as InMemoryFileSystem & { getRootHandle(): unknown };
    fs.getRootHandle = () => ({});
    handles.storeHandle.mockRejectedValue(new Error('idb'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useBaseStore.setState({ status: 'ready', baseName: 'core', chain: [{ name: 'core', fs }] });
    await expect(openBaseProject()).resolves.toBeUndefined();
    vi.mocked(console.error).mockRestore();
  });

  it('a failing handle store opens nothing, not even a Recent project with the base folder\'s name', async () => {
    const fs = new InMemoryFileSystem('core') as InMemoryFileSystem & { getRootHandle(): unknown };
    fs.getRootHandle = () => ({});
    handles.getHandle.mockRejectedValue(new Error('idb'));
    handles.storeHandle.mockRejectedValue(new Error('idb'));
    useFileStore.setState({ error: null });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useBaseStore.setState({ status: 'ready', baseName: 'core', chain: [{ name: 'core', fs }] });
    await openBaseProject();
    expect(openRecent).not.toHaveBeenCalled();
    expect(useFileStore.getState().error).toBe('Failed to open the base project.');
    vi.mocked(console.error).mockRestore();
  });

  it('Change base folder is hidden when the declared path stays inside the opened folder', () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn());
    useBaseStore.setState({ baseName: 'core', declaredPath: 'vendor/core' });
    expect(canChangeBaseFolder()).toBe(false);
    useBaseStore.setState({ declaredPath: '../core' });
    expect(canChangeBaseFolder()).toBe(true);
    vi.unstubAllGlobals();
  });

  it('does nothing while the base is not known', async () => {
    useBaseStore.setState({ status: 'needs-folder', chain: [] });
    await openBaseProject();
    expect(openRecent).not.toHaveBeenCalled();
  });
});
