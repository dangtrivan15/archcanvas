import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import {
  applyUpdate,
  checkForUpdates,
  installRemoteNodeDef,
  syncOfficialNodeDefs,
  uninstallRemoteNodeDef,
} from '@/shell/registryService';
import type { Session } from '@/session';
import { createTestSession } from '../helpers/session';

// The registry service's poll across view-only and writable opens is in registryStore-viewOnly.shell.test.ts.

const NODEDEF = `
kind: NodeDef
apiVersion: v1
metadata:
  name: x
  namespace: mine
  version: "1.0.0"
  displayName: X
  description: A local type
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;

/**
 * A view-only copy, opened in the session: `fs` is the session's write gate over the copy's files. Every write
 * attempt counts, whether the gate refused it or it reached the copy's read-only file system.
 */
async function spyingReadOnlyFs(session: Session) {
  const mem = new InMemoryFileSystem('proj');
  await mem.writeFile('archcanvas/main.yaml', 'apiVersion: archcanvas/v1\nproject: { name: p }\nnodes:\n  - { id: a, type: mine/x }\n');
  await mem.writeFile('archcanvas/nodedefs/x.yaml', NODEDEF);
  const source = snapshotSource(mem, 'proj', 'copied just now');
  const writes = {
    writeFile: vi.spyOn(source.fs, 'writeFile'),
    mkdir: vi.spyOn(source.fs, 'mkdir'),
    deleteFile: vi.spyOn(source.fs, 'deleteFile'),
  };
  await session.file.getState().openProject(source);
  const fs = session.file.getState().fs as GatedFileSystem;
  const writeCount = () =>
    fs.refused.length + writes.writeFile.mock.calls.length + writes.mkdir.mock.calls.length + writes.deleteFile.mock.calls.length;
  return { fs, writeCount };
}

describe('registryStore on a view-only project', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let session: Session;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(() => { throw new Error('network'); });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    session = createTestSession();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('initialize makes no write, no request, no timer', async () => {
    const { fs, writeCount } = await spyingReadOnlyFs(session);
    const timers = vi.getTimerCount();
    await session.types.getState().initialize(fs);
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
    expect(writeCount()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(timers);
    const s = session.types.getState();
    expect(s.status).toBe('ready');
    expect(s.resolve('mine/x')).toBeDefined();
    expect(s.lockfile).not.toBeNull();
  });

  it('reloadProjectLocal never rewrites the lockfile', async () => {
    const { fs, writeCount } = await spyingReadOnlyFs(session);
    await session.types.getState().initialize(fs);
    await session.types.getState().reloadProjectLocal(fs);
    expect(writeCount()).toBe(0);
    expect(session.types.getState().lockfile).not.toBeNull();
    expect(session.types.getState().loadErrors).toEqual([]);
    expect(session.types.getState().resolve('mine/x')).toBeDefined();
  });

  it('install/uninstall/applyUpdate/syncOfficialNodeDefs refuse on a read-only fs', async () => {
    const { fs, writeCount } = await spyingReadOnlyFs(session);
    await session.types.getState().initialize(fs);
    await expect(installRemoteNodeDef(session, fs, { namespace: 'a', name: 'b', latestVer: '1.0.0' })).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(uninstallRemoteNodeDef(session, fs, 'a', 'b')).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(applyUpdate(session, fs, 'a', 'b')).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(syncOfficialNodeDefs(session, fs)).rejects.toThrow(VIEW_ONLY_TEXT);
    expect(writeCount()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an unvendored community type uses the unknown-type fallback', async () => {
    const { fs } = await spyingReadOnlyFs(session);
    await session.types.getState().initialize(fs);
    expect(session.types.getState().resolve('community/not-vendored')).toBeUndefined();
  });

  it('checkForUpdates makes no request for a view-only project, even with remote types known', async () => {
    const { fs } = await spyingReadOnlyFs(session);
    await session.types.getState().initialize(fs);
    session.types.setState({ remoteInstalledVersions: new Map([['a/b', '1.0.0']]) });
    await checkForUpdates(session);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(session.types.getState().updatesCheckStatus).toBe('idle');
  });
});
