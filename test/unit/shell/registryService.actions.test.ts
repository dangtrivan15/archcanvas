import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  applyUpdate,
  checkForUpdates,
  installRemoteNodeDef,
  uninstallRemoteNodeDef,
  useRegistryStatusStore,
} from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

// The registry service's network actions, moved from test/unit/store/registryStore.test.ts with the
// actions: the project's data is still read from and written to the registry store.

// Mock localStorage for pinned versions tests
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => { store[key] = value; },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
  };
})();
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true });

// JS-object form of a community NodeDef — used to mock the registry detail
// endpoint, which serves NodeDef contents as a JSON blob (not raw YAML).
const remoteNodeDefBlob = {
  kind: 'NodeDef',
  apiVersion: 'v1',
  metadata: {
    name: 'kubernetes-deployment',
    namespace: 'community',
    version: '1.0.0',
    displayName: 'Kubernetes Deployment',
    description: 'A K8s Deployment node',
    icon: 'Box',
    shape: 'rectangle',
  },
  spec: { ports: [] },
};

function makeDetailResponse(blob: unknown, version = '1.0.0') {
  return {
    nodedef: { namespace: 'community', name: 'kubernetes-deployment', latestVer: version },
    version: { nodedefId: 'mock-id', version, blob, publishedAt: '2026-01-01T00:00:00.000Z' },
  };
}

describe('registry service — network actions', () => {
  beforeEach(() => {
    // Reset store state between tests
    currentSession().types.setState({
      registry: null,
      status: 'idle',
      builtinCount: 0,
      projectLocalCount: 0,
      projectLocalKeys: new Set(),
      remoteInstalledCount: 0,
      remoteInstalledKeys: new Set(),
      remoteInstalledVersions: new Map(),
      overrides: [],
      loadErrors: [],
      availableUpdates: new Map(),
      updatesCheckStatus: 'idle',
    });
    useRegistryStatusStore.setState({ pinnedVersions: new Map() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('installRemoteNodeDef', () => {
    it('downloads, writes, and reloads so the def is resolvable', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeDetailResponse(remoteNodeDefBlob),
      }));

      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);

      const summary = {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
        displayName: 'Kubernetes Deployment',
      };

      await installRemoteNodeDef(currentSession(), fs, summary);

      // Should now be resolvable
      const def = currentSession().types.getState().resolve('community/kubernetes-deployment');
      expect(def).toBeDefined();
      expect(def?.metadata.name).toBe('kubernetes-deployment');
    });

    it('after install, remoteInstalledKeys contains the installed key', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeDetailResponse(remoteNodeDefBlob),
      }));

      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);

      const summary = {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
      };

      await installRemoteNodeDef(currentSession(), fs, summary);

      const state = currentSession().types.getState();
      expect(state.remoteInstalledKeys.has('community/kubernetes-deployment')).toBe(true);
      expect(state.remoteInstalledCount).toBe(1);
      expect(state.projectLocalKeys.has('community/kubernetes-deployment')).toBe(false);
    });

    it('throws when download fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
      }));

      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);

      const summary = {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
      };

      await expect(
        installRemoteNodeDef(currentSession(), fs, summary),
      ).rejects.toThrow('Failed to fetch NodeDef detail: 503');
    });
  });

  describe('uninstallRemoteNodeDef', () => {
    async function installFixture() {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeDetailResponse(remoteNodeDefBlob),
      }));
      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);
      await installRemoteNodeDef(currentSession(), fs, {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
      });
      return fs;
    }

    it('removes the file from disk', async () => {
      const fs = await installFixture();
      const filePath = 'archcanvas/nodedefs/community-kubernetes-deployment.yaml';
      expect(await fs.exists(filePath)).toBe(true);

      await uninstallRemoteNodeDef(
        currentSession(), fs, 'community', 'kubernetes-deployment',
      );

      expect(await fs.exists(filePath)).toBe(false);
    });

    it('removes the lockfile entry', async () => {
      const fs = await installFixture();
      expect(currentSession().types.getState().lockfile?.entries['community/kubernetes-deployment']).toBeDefined();

      await uninstallRemoteNodeDef(
        currentSession(), fs, 'community', 'kubernetes-deployment',
      );

      expect(currentSession().types.getState().lockfile?.entries['community/kubernetes-deployment']).toBeUndefined();
    });

    it('reloads registry so the def is no longer resolvable', async () => {
      const fs = await installFixture();
      expect(currentSession().types.getState().resolve('community/kubernetes-deployment')).toBeDefined();

      await uninstallRemoteNodeDef(
        currentSession(), fs, 'community', 'kubernetes-deployment',
      );

      expect(currentSession().types.getState().resolve('community/kubernetes-deployment')).toBeUndefined();
      expect(currentSession().types.getState().remoteInstalledKeys.has('community/kubernetes-deployment')).toBe(false);
    });

    it('clears any availableUpdates entry for the uninstalled key', async () => {
      const fs = await installFixture();
      // Simulate an in-flight update notification for this key
      currentSession().types.setState({
        availableUpdates: new Map([['community/kubernetes-deployment', '1.1.0']]),
      });

      await uninstallRemoteNodeDef(
        currentSession(), fs, 'community', 'kubernetes-deployment',
      );

      expect(currentSession().types.getState().availableUpdates.has('community/kubernetes-deployment')).toBe(false);
    });

    it('is tolerant of an already-missing file (lockfile cleanup still runs)', async () => {
      const fs = await installFixture();
      const filePath = 'archcanvas/nodedefs/community-kubernetes-deployment.yaml';
      // External actor removed the file; lockfile still references it
      await fs.deleteFile(filePath);

      await expect(
        uninstallRemoteNodeDef(
          currentSession(), fs, 'community', 'kubernetes-deployment',
        ),
      ).resolves.toBeUndefined();

      expect(currentSession().types.getState().lockfile?.entries['community/kubernetes-deployment']).toBeUndefined();
    });
  });

  describe('checkForUpdates', () => {
    it('sets availableUpdates when the registry returns newer versions', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          updates: [
            { namespace: 'community', name: 'kubernetes-deployment', latestVersion: '2.0.0' },
          ],
        }),
      }));

      currentSession().types.setState({
        remoteInstalledVersions: new Map([['community/kubernetes-deployment', '1.0.0']]),
      });

      await checkForUpdates(currentSession());

      const state = currentSession().types.getState();
      expect(state.availableUpdates.get('community/kubernetes-deployment')).toBe('2.0.0');
      expect(state.updatesCheckStatus).toBe('done');
    });

    it('marks the check as failed, keeping the updates it already knew, when the registry cannot be reached', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

      currentSession().types.setState({
        remoteInstalledVersions: new Map([['community/kubernetes-deployment', '1.0.0']]),
        availableUpdates: new Map([['community/kubernetes-deployment', '2.0.0']]),
      });

      await expect(checkForUpdates(currentSession())).resolves.toBeUndefined();

      const state = currentSession().types.getState();
      expect(state.updatesCheckStatus).toBe('error');
      expect(state.availableUpdates.get('community/kubernetes-deployment')).toBe('2.0.0');
    });

    it('is a no-op when there are no remote entries installed', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      currentSession().types.setState({ remoteInstalledVersions: new Map() });

      await checkForUpdates(currentSession());

      expect(fetchMock).not.toHaveBeenCalled();
      expect(currentSession().types.getState().availableUpdates.size).toBe(0);
    });
  });

  describe('applyUpdate', () => {
    it('downloads, reloads, and removes the entry from availableUpdates', async () => {
      const fs = new InMemoryFileSystem();

      // Pre-seed with a remote nodedef
      const lockfileYaml = [
        '# Auto-generated by ArchCanvas',
        'lockfileVersion: 1',
        "resolvedAt: '2026-01-01T00:00:00.000Z'",
        'entries:',
        '  community/kubernetes-deployment:',
        "    version: '1.0.0'",
        '    source: remote',
      ].join('\n');
      const remoteYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: kubernetes-deployment
  namespace: community
  version: "2.0.0"
  displayName: Kubernetes Deployment
  description: A K8s Deployment node
  icon: Box
  shape: rectangle
spec:
  ports: []
`;
      fs.seed({
        'archcanvas/nodedefs/community-kubernetes-deployment.yaml': remoteYaml.replace('2.0.0', '1.0.0'),
        'archcanvas/registry.lock.yaml': lockfileYaml,
      });

      // Mock fetch: first call hits the detail endpoint (for downloadAndInstallNodeDef),
      // subsequent calls (checkForUpdates) return empty updates
      const remoteBlob = { ...remoteNodeDefBlob, metadata: { ...remoteNodeDefBlob.metadata, version: '2.0.0' } };
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => makeDetailResponse(remoteBlob, '2.0.0') })
        .mockResolvedValue({ ok: true, json: async () => ({ updates: [] }) })
      );

      currentSession().types.setState({
        availableUpdates: new Map([['community/kubernetes-deployment', '2.0.0']]),
      });
      useRegistryStatusStore.setState({ pinnedVersions: new Map() });

      await applyUpdate(currentSession(), fs, 'community', 'kubernetes-deployment');

      const state = currentSession().types.getState();
      expect(state.availableUpdates.has('community/kubernetes-deployment')).toBe(false);
      expect(useRegistryStatusStore.getState().pinnedVersions.has('community/kubernetes-deployment')).toBe(false);
    });
  });

  describe('dismissUpdate', () => {
    it('adds the entry to pinnedVersions and persists to localStorage', () => {
      localStorageMock.clear();
      useRegistryStatusStore.setState({ pinnedVersions: new Map() });

      useRegistryStatusStore.getState().dismissUpdate('community/kubernetes-deployment', '2.0.0');

      const state = useRegistryStatusStore.getState();
      expect(state.pinnedVersions.get('community/kubernetes-deployment')).toBe('2.0.0');

      const stored = JSON.parse(localStorageMock.getItem('archcanvas:registry-pinned-versions') ?? '{}');
      expect(stored['community/kubernetes-deployment']).toBe('2.0.0');
    });
  });
});
