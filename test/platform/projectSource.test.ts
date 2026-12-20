import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { isWritable } from '@/platform/fileSystem';
import { readOnlyFileSystem } from '@/platform/readOnlyFileSystem';
import { readOnlyView } from '@/storage/pins/readOnlyView';
import { localFolderSource, memorySource, snapshotSource } from '@/platform/projectSource';
import { useFileStore } from '@/store/fileStore';

describe('project sources', () => {
  it('snapshotSource is never writable', () => {
    const mem = new InMemoryFileSystem();
    const s = snapshotSource(mem, 'p', 'd');
    expect(s.kind).toBe('snapshot');
    expect(s.capabilities).toEqual({ write: false, watch: false });
    expect(isWritable(s.fs)).toBe(false);
  });

  it('snapshotSource does not wrap a read-only file system twice', () => {
    const view = readOnlyView(new InMemoryFileSystem(), 'snapshots/x', 'p');
    expect(snapshotSource(view, 'p', 'd').fs).toBe(view);
  });

  it('localFolderSource follows the fs', () => {
    const mem = new InMemoryFileSystem();
    expect(localFolderSource(mem).capabilities).toEqual({ write: true, watch: true });
    expect(localFolderSource(readOnlyFileSystem(mem)).capabilities.write).toBe(false);
  });

  it('memorySource follows the fs and takes a name', () => {
    const mem = new InMemoryFileSystem('n');
    expect(memorySource(mem).name).toBe('n');
    expect(memorySource(mem, 'other').name).toBe('other');
    expect(memorySource(readOnlyFileSystem(mem)).capabilities.write).toBe(false);
  });

  it('fileStore keeps the source', async () => {
    const fs = new InMemoryFileSystem();
    await useFileStore.getState().openProject(memorySource(fs));
    expect(useFileStore.getState().source?.kind).toBe('memory');
    expect(useFileStore.getState().fs).toBe(fs);
  });
});
