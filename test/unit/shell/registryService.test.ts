import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import * as service from '@/shell/registryService';
import { startRegistryService, useRegistryStatusStore } from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';

const STATS = 'https://registry.archcanvas.dev/api/v1/stats';
const CHECK = 'https://registry.archcanvas.dev/api/v1/nodedefs/check-updates';
const FIVE_MINUTES = 5 * 60 * 1000;
const PINNED_KEY = 'archcanvas:registry-pinned-versions';

const COMMUNITY_TYPE = `
kind: NodeDef
apiVersion: v1
metadata:
  name: widget
  namespace: acme
  version: "1.0.0"
  displayName: Widget
  description: An installed community type
  icon: Box
  shape: rectangle
spec:
  ports: []
`;

const LOCKFILE = [
  'lockfileVersion: 1',
  "resolvedAt: '2026-01-01T00:00:00.000Z'",
  'entries:',
  '  acme/widget:',
  "    version: '1.0.0'",
  '    source: remote',
].join('\n');

/** A project with one installed community type, so its load has an update check to run. */
function writableProject(name = 'w'): FileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed({
    'archcanvas/nodedefs/acme-widget.yaml': COMMUNITY_TYPE,
    'archcanvas/registry.lock.yaml': LOCKFILE,
  });
  return fs;
}

/** The same project, as the session's open view-only copy. */
function viewOnlyProject(): FileSystem {
  const copy = snapshotSource(writableProject('v'), 'v', 'copied just now');
  currentSession().file.setState({ source: copy, fs: copy.fs });
  return copy.fs;
}

/** Every request the registry got, by URL. */
let requests: string[];
const count = (url: string) => requests.filter((u) => u === url).length;

describe('registry service', () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requests.push(url);
        if (url === STATS) return { ok: true, json: async () => ({ totalNodeDefs: 7, totalNamespaces: 1, totalDownloads: 0 }) };
        if (url === CHECK) return { ok: true, json: async () => ({ updates: [] }) };
        throw new Error(`unexpected request: ${url}`);
      }),
    );
    useRegistryStatusStore.setState({ remoteStatus: 'unknown', communityTotalCount: 0 });
    currentSession().types.setState({ registry: null, status: 'idle', lockfile: null, updatesCheckStatus: 'idle' });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    currentSession().file.setState({ source: null, fs: null });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fetches the status at start and every 5 minutes after; the stop function ends the poll', async () => {
    stop = startRegistryService();
    expect(count(STATS)).toBe(1);
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(count(STATS)).toBe(2);
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(count(STATS)).toBe(3);
    expect(useRegistryStatusStore.getState().remoteStatus).toBe('online');
    expect(useRegistryStatusStore.getState().communityTotalCount).toBe(7);

    stop();
    stop = undefined;
    await vi.advanceTimersByTimeAsync(3 * FIVE_MINUTES);
    expect(count(STATS)).toBe(3);
  });

  it('a writable load runs the official sync, the update check and a status fetch once, and restarts the poll', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs').mockResolvedValue();
    stop = startRegistryService();
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    requests = [];

    const fs = writableProject();
    await currentSession().types.getState().initialize(fs);
    await vi.advanceTimersByTimeAsync(0);

    expect(sync).toHaveBeenCalledTimes(1);
    const synced = sync.mock.calls.find((c) => c[1] === fs);
    expect(synced).toBeDefined();
    expect(synced![0]).toBe(currentSession());
    expect(count(CHECK)).toBe(1);
    expect(count(STATS)).toBe(1);

    // The poll restarted at the load: no tick where the start-up poll would have ticked, one 5 minutes after the load.
    await vi.advanceTimersByTimeAsync(60 * 1000 + 1000);
    expect(count(STATS)).toBe(1);
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(count(STATS)).toBe(2);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(count(CHECK)).toBe(1);
  });

  it('a writable load with no community types installed runs no update check', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs').mockResolvedValue();
    stop = startRegistryService();
    requests = [];

    const fs = new InMemoryFileSystem('plain');
    await currentSession().types.getState().initialize(fs);
    await vi.advanceTimersByTimeAsync(0);

    const synced = sync.mock.calls.find((c) => c[1] === fs);
    expect(synced).toBeDefined();
    expect(synced![0]).toBe(currentSession());
    expect(count(CHECK)).toBe(0);
    expect(count(STATS)).toBe(1);
  });

  it('a view-only load stops the poll before anything is read, and no request follows', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs');
    stop = startRegistryService();
    expect(count(STATS)).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    requests = [];

    const load = currentSession().types.getState().initialize(viewOnlyProject());
    expect(vi.getTimerCount()).toBe(0);
    await load;
    await vi.advanceTimersByTimeAsync(3 * FIVE_MINUTES);

    expect(requests).toEqual([]);
    expect(sync).not.toHaveBeenCalled();
    expect(currentSession().types.getState().status).toBe('ready');
  });

  it('a load of a project that another open has replaced runs nothing', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs').mockResolvedValue();
    stop = startRegistryService();
    const replaced = writableProject('a');
    await currentSession().types.getState().initialize(writableProject('b'));
    await vi.advanceTimersByTimeAsync(0);
    sync.mockClear();
    requests = [];

    currentSession().types.setState({ loaded: { fs: replaced, writable: true, seq: 1_000_000 } });
    await vi.advanceTimersByTimeAsync(0);

    expect(sync).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });

  it('nothing reacts to a load before the service starts or after it stops', async () => {
    const sync = vi.spyOn(service, 'syncOfficialNodeDefs').mockResolvedValue();
    await currentSession().types.getState().initialize(writableProject());
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(sync).not.toHaveBeenCalled();
    expect(requests).toEqual([]);

    startRegistryService()();
    requests = [];
    await currentSession().types.getState().initialize(writableProject());
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES);
    expect(sync).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });

  it('dismissUpdate pins the version and persists it', () => {
    localStorage.removeItem(PINNED_KEY);
    useRegistryStatusStore.setState({ pinnedVersions: new Map() });

    useRegistryStatusStore.getState().dismissUpdate('acme/widget', '2.0.0');

    expect(useRegistryStatusStore.getState().pinnedVersions.get('acme/widget')).toBe('2.0.0');
    expect(JSON.parse(localStorage.getItem(PINNED_KEY) ?? '{}')).toEqual({ 'acme/widget': '2.0.0' });
  });

  it('tests reach the status store through window.__archcanvas_registryStatus__', () => {
    expect((window as unknown as Record<string, unknown>).__archcanvas_registryStatus__).toBe(useRegistryStatusStore);
  });

  it('a new page reads the pinned versions saved earlier', async () => {
    localStorage.setItem(PINNED_KEY, JSON.stringify({ 'acme/widget': '2.0.0' }));
    vi.resetModules();
    try {
      const fresh = await import('@/shell/registryService');
      expect(fresh.useRegistryStatusStore.getState().pinnedVersions.get('acme/widget')).toBe('2.0.0');
    } finally {
      localStorage.removeItem(PINNED_KEY);
      // The fresh module pointed the window hook at its own store.
      (window as unknown as Record<string, unknown>).__archcanvas_registryStatus__ = useRegistryStatusStore;
    }
  });
});
