import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import {
  applyUpdate,
  checkForUpdates,
  installRemoteNodeDef,
  startRegistryService,
  syncOfficialNodeDefs,
  uninstallRemoteNodeDef,
} from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';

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
async function spyingReadOnlyFs() {
  const mem = new InMemoryFileSystem('proj');
  await mem.writeFile('archcanvas/main.yaml', 'apiVersion: archcanvas/v1\nproject: { name: p }\nnodes:\n  - { id: a, type: mine/x }\n');
  await mem.writeFile('archcanvas/nodedefs/x.yaml', NODEDEF);
  const source = snapshotSource(mem, 'proj', 'copied just now');
  const writes = {
    writeFile: vi.spyOn(source.fs, 'writeFile'),
    mkdir: vi.spyOn(source.fs, 'mkdir'),
    deleteFile: vi.spyOn(source.fs, 'deleteFile'),
  };
  await currentSession().file.getState().openProject(source);
  const fs = currentSession().file.getState().fs as GatedFileSystem;
  const writeCount = () =>
    fs.refused.length + writes.writeFile.mock.calls.length + writes.mkdir.mock.calls.length + writes.deleteFile.mock.calls.length;
  return { fs, writeCount };
}

describe('registryStore on a view-only project', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  /** Stops the registry service, when a test started it. */
  let stopService: (() => void) | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn(() => { throw new Error('network'); });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    stopService?.();
    stopService = undefined;
    currentSession().file.setState({
      source: null, fs: null, status: 'idle', projectPath: null, error: null, project: null, extendsBase: undefined, dirtyCanvases: new Set(),
    });
    vi.useRealTimers();
  });

  it('initialize makes no write, no request, no timer', async () => {
    const { fs, writeCount } = await spyingReadOnlyFs();
    const timers = vi.getTimerCount();
    await currentSession().types.getState().initialize(fs);
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
    expect(writeCount()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(timers);
    const s = currentSession().types.getState();
    expect(s.status).toBe('ready');
    expect(s.resolve('mine/x')).toBeDefined();
    expect(s.lockfile).not.toBeNull();
  });

  it('reloadProjectLocal never rewrites the lockfile', async () => {
    const { fs, writeCount } = await spyingReadOnlyFs();
    await currentSession().types.getState().initialize(fs);
    await currentSession().types.getState().reloadProjectLocal(fs);
    expect(writeCount()).toBe(0);
    expect(currentSession().types.getState().lockfile).not.toBeNull();
    expect(currentSession().types.getState().loadErrors).toEqual([]);
    expect(currentSession().types.getState().resolve('mine/x')).toBeDefined();
  });

  it('install/uninstall/applyUpdate/syncOfficialNodeDefs refuse on a read-only fs', async () => {
    const { fs, writeCount } = await spyingReadOnlyFs();
    await currentSession().types.getState().initialize(fs);
    await expect(installRemoteNodeDef(currentSession(), fs, { namespace: 'a', name: 'b', latestVer: '1.0.0' })).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(uninstallRemoteNodeDef(currentSession(), fs, 'a', 'b')).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(applyUpdate(currentSession(), fs, 'a', 'b')).rejects.toThrow(VIEW_ONLY_TEXT);
    await expect(syncOfficialNodeDefs(currentSession(), fs)).rejects.toThrow(VIEW_ONLY_TEXT);
    expect(writeCount()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an unvendored community type uses the unknown-type fallback', async () => {
    const { fs } = await spyingReadOnlyFs();
    await currentSession().types.getState().initialize(fs);
    expect(currentSession().types.getState().resolve('community/not-vendored')).toBeUndefined();
  });

  it('checkForUpdates makes no request for a view-only project, even with remote types known', async () => {
    const { fs } = await spyingReadOnlyFs();
    await currentSession().types.getState().initialize(fs);
    currentSession().types.setState({ remoteInstalledVersions: new Map([['a/b', '1.0.0']]) });
    await checkForUpdates(currentSession());
    expect(fetchMock).not.toHaveBeenCalled();
    expect(currentSession().types.getState().updatesCheckStatus).toBe('idle');
  });

  it('opening a view-only copy stops the start-up poll', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('network')));
    await currentSession().types.getState().initialize();
    stopService = startRegistryService();
    expect(fetchMock).toHaveBeenCalled();
    const { fs } = await spyingReadOnlyFs();
    await currentSession().types.getState().initialize(fs);
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
    expect(fetchMock).toHaveBeenCalledTimes(0);
  });

  it('a writable project opened afterwards restarts the poll', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('network')));
    stopService = startRegistryService();
    const { fs } = await spyingReadOnlyFs();
    await currentSession().types.getState().initialize(fs);
    const writable = new InMemoryFileSystem('w');
    writable.seed({ 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject: { name: w }\nnodes:\n  - { id: a, type: compute/service }\n' });
    await currentSession().file.getState().openProject(memorySource(writable));
    fetchMock.mockClear();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
    expect(fetchMock).toHaveBeenCalled();
  });
});
