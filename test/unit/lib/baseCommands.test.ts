import { describe, it, expect, vi, beforeEach } from 'vitest';

const handles = vi.hoisted(() => ({ storeHandle: vi.fn() }));
vi.mock('@/platform/handleStore', () => handles);

import { openBaseProject, immediateBase } from '@/lib/baseCommands';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

describe('base commands', () => {
  const openRecent = vi.fn();
  beforeEach(() => {
    openRecent.mockReset();
    handles.storeHandle.mockReset();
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
    expect(handles.storeHandle).toHaveBeenCalledWith('core', handle);
    expect(openRecent).toHaveBeenCalledWith('core');
  });

  it('does nothing while the base is not known', async () => {
    useBaseStore.setState({ status: 'needs-folder', chain: [] });
    await openBaseProject();
    expect(openRecent).not.toHaveBeenCalled();
  });
});
