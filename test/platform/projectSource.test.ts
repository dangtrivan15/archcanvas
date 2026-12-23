import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { isWritable } from '@/platform/fileSystem';
import { readOnlyFileSystem } from '@/platform/readOnlyFileSystem';
import { readOnlyView } from '@/storage/pins/readOnlyView';
import { localFolderSource, memorySource, snapshotSource } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import { serializeCanvas } from '@/storage/yamlCodec';
import { createTestSession } from '../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function seeded(name: string): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name },
      nodes: [{ id: 'svc-api', type: 'compute/service' }],
    } as never),
  });
  return fs;
}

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

  it('fileStore keeps the source, its files behind the session\'s write gate', async () => {
    const fs = new InMemoryFileSystem();
    await session.file.getState().openProject(memorySource(fs));
    expect(session.file.getState().source?.kind).toBe('memory');
    expect(session.file.getState().source?.fs).toBe(session.file.getState().fs);
    expect((session.file.getState().fs as GatedFileSystem).inner).toBe(fs);
  });

  it('a failed load keeps source and fs together', async () => {
    const a = seeded('a');
    await session.file.getState().openProject(memorySource(a));
    const sourceA = session.file.getState().source;
    expect(session.file.getState().status).toBe('loaded');

    // Passes openProject's checks, then fails inside the load.
    const b = seeded('b');
    const read = b.readFile.bind(b);
    let reads = 0;
    b.readFile = async (path: string) => {
      if (path === 'archcanvas/main.yaml' && ++reads > 1) throw new Error('boom');
      return read(path);
    };
    await session.file.getState().openProject(memorySource(b));

    const state = session.file.getState();
    expect(state.status).toBe('error');
    expect((state.fs as GatedFileSystem).inner).toBe(a);
    expect(state.source).toBe(sourceA);
    expect(state.source?.fs).toBe(state.fs);
  });
});
