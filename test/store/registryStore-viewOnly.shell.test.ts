import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import { startRegistryService } from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';

// The registry service's poll, which follows the website's session, across view-only and writable opens. The
// types store on a view-only project, in a session of the test's own, is in registryStore-viewOnly.test.ts.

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

/** A view-only copy, opened in the website's session: `fs` is the session's write gate over the copy's files. */
async function spyingReadOnlyFs() {
  const mem = new InMemoryFileSystem('proj');
  await mem.writeFile('archcanvas/main.yaml', 'apiVersion: archcanvas/v1\nproject: { name: p }\nnodes:\n  - { id: a, type: mine/x }\n');
  await mem.writeFile('archcanvas/nodedefs/x.yaml', NODEDEF);
  const source = snapshotSource(mem, 'proj', 'copied just now');
  await currentSession().file.getState().openProject(source);
  const fs = currentSession().file.getState().fs as GatedFileSystem;
  return { fs };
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
    // Nothing here swaps the website's session, so each test leaves it with no project, as the start screen has it.
    const file = currentSession().file;
    file.setState({
      source: null, fs: null, status: 'idle', projectPath: null, error: null, errorsCleared: file.getState().errorsCleared + 1,
      project: null, extendsBase: undefined, dirtyCanvases: new Set(),
    });
    vi.useRealTimers();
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
