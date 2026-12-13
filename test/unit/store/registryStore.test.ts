import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { useRegistryStore, computeEffectiveUpdateCount } from '@/store/registryStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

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

const validNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: custom-node
  namespace: custom
  version: "1.0.0"
  displayName: Custom Node
  description: A custom node
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;

const invalidNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: bad
spec: {}
`;

const overrideNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: service
  namespace: compute
  version: "2.0.0"
  displayName: Custom Service
  description: A custom service override
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;

const remoteNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: kubernetes-deployment
  namespace: community
  version: "1.0.0"
  displayName: Kubernetes Deployment
  description: A K8s Deployment node
  icon: Box
  shape: rectangle
spec:
  ports: []
`;

// JS-object form of remoteNodeDefYaml — used to mock the registry detail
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

describe('registryStore', () => {
  beforeEach(() => {
    // Reset store state between tests
    useRegistryStore.setState({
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
      pinnedVersions: new Map(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('before initialization — safe no-ops', () => {
    it('resolve returns undefined', () => {
      expect(useRegistryStore.getState().resolve('compute/service')).toBeUndefined();
    });

    it('list returns empty array', () => {
      expect(useRegistryStore.getState().list()).toEqual([]);
    });

    it('search returns empty array', () => {
      expect(useRegistryStore.getState().search('service')).toEqual([]);
    });

    it('listByNamespace returns empty array', () => {
      expect(useRegistryStore.getState().listByNamespace('compute')).toEqual([]);
    });

    it('initial status is idle', () => {
      expect(useRegistryStore.getState().status).toBe('idle');
    });
  });

  describe('initialize', () => {
    it('transitions from idle → loading → ready', async () => {
      // Capture all status values seen during the lifecycle
      const statusHistory: string[] = [useRegistryStore.getState().status];
      const unsub = useRegistryStore.subscribe((state) => {
        statusHistory.push(state.status);
      });

      await useRegistryStore.getState().initialize();
      unsub();

      // Verify correct ordering: idle → loading → ready
      const idleIdx = statusHistory.indexOf('idle');
      const loadingIdx = statusHistory.indexOf('loading');
      const readyIdx = statusHistory.indexOf('ready');
      expect(idleIdx).toBeLessThan(loadingIdx);
      expect(loadingIdx).toBeLessThan(readyIdx);
      // Final state must be ready
      expect(useRegistryStore.getState().status).toBe('ready');
    });

    it('populates registry after initialization', async () => {
      await useRegistryStore.getState().initialize();
      expect(useRegistryStore.getState().registry).not.toBeNull();
    });

    it('accepts optional fs parameter without error (forward-compat)', async () => {
      await expect(useRegistryStore.getState().initialize(undefined)).resolves.toBeUndefined();
    });
  });

  describe('after initialization', () => {
    beforeEach(async () => {
      await useRegistryStore.getState().initialize();
    });

    describe('list', () => {
      it('returns all 40 built-in NodeDefs', () => {
        const defs = useRegistryStore.getState().list();
        expect(defs).toHaveLength(40);
      });

      it('returns NodeDef objects with metadata', () => {
        const defs = useRegistryStore.getState().list();
        expect(defs[0]).toHaveProperty('metadata');
        expect(defs[0].metadata).toHaveProperty('name');
        expect(defs[0].metadata).toHaveProperty('namespace');
      });
    });

    describe('resolve', () => {
      it('returns a NodeDef for known built-in type', () => {
        const def = useRegistryStore.getState().resolve('compute/service');
        expect(def).toBeDefined();
        expect(def?.metadata.namespace).toBe('compute');
        expect(def?.metadata.name).toBe('service');
      });

      it('returns undefined for unknown type', () => {
        expect(useRegistryStore.getState().resolve('nonexistent/type')).toBeUndefined();
      });

      it('returns undefined for empty string', () => {
        expect(useRegistryStore.getState().resolve('')).toBeUndefined();
      });
    });

    describe('search', () => {
      it('finds matching defs by name substring', () => {
        const results = useRegistryStore.getState().search('service');
        expect(results.length).toBeGreaterThan(0);
        // Every result should relate to "service"
        for (const def of results) {
          const { name, displayName, description } = def.metadata;
          const tags = def.metadata.tags ?? [];
          const combined = [name, displayName, description, ...tags].join(' ').toLowerCase();
          expect(combined).toContain('service');
        }
      });

      it('returns empty array for a query with no matches', () => {
        expect(useRegistryStore.getState().search('zzznomatch999')).toEqual([]);
      });

      it('search is case-insensitive', () => {
        const lower = useRegistryStore.getState().search('service');
        const upper = useRegistryStore.getState().search('SERVICE');
        expect(lower).toHaveLength(upper.length);
      });
    });

    describe('listByNamespace', () => {
      it('filters defs by namespace', () => {
        const results = useRegistryStore.getState().listByNamespace('compute');
        expect(results.length).toBeGreaterThan(0);
        for (const def of results) {
          expect(def.metadata.namespace).toBe('compute');
        }
      });

      it('returns empty array for unknown namespace', () => {
        expect(useRegistryStore.getState().listByNamespace('nonexistent')).toEqual([]);
      });

      it('results from all namespaces add up to full list', () => {
        const all = useRegistryStore.getState().list();
        const namespaces = [...new Set(all.map((d) => d.metadata.namespace))];
        const total = namespaces.reduce(
          (sum, ns) => sum + useRegistryStore.getState().listByNamespace(ns).length,
          0,
        );
        expect(total).toBe(all.length);
      });
    });
  });

  describe('initialize with project-local defs', () => {
    it('loads project-local defs when fs and projectRoot are provided', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        '.archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });

      await useRegistryStore.getState().initialize(fs);

      const state = useRegistryStore.getState();
      expect(state.status).toBe('ready');
      expect(state.builtinCount).toBe(40);
      expect(state.builtinKeys.size).toBe(40);
      expect(state.builtinKeys.has('compute/service')).toBe(true);
      expect(state.projectLocalCount).toBe(1);
      expect(state.projectLocalKeys.has('custom/custom-node')).toBe(true);
      expect(state.loadErrors).toHaveLength(0);
    });

    it('sets loadErrors for invalid YAML files', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        '.archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
      });

      await useRegistryStore.getState().initialize(fs);

      const state = useRegistryStore.getState();
      expect(state.status).toBe('ready');
      expect(state.projectLocalCount).toBe(0);
      expect(state.loadErrors.length).toBeGreaterThan(0);
      expect(state.loadErrors[0].file).toBe('bad.yaml');
    });

    it('detects overrides when project-local shadows builtin', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        '.archcanvas/nodedefs/service.yaml': overrideNodeDefYaml,
      });

      await useRegistryStore.getState().initialize(fs);

      const state = useRegistryStore.getState();
      expect(state.overrides.length).toBeGreaterThan(0);
    });

    it('initializes cleanly when .archcanvas/nodedefs/ does not exist', async () => {
      const fs = new InMemoryFileSystem();
      await useRegistryStore.getState().initialize(fs);

      const state = useRegistryStore.getState();
      expect(state.status).toBe('ready');
      expect(state.projectLocalCount).toBe(0);
      expect(state.projectLocalKeys.size).toBe(0);
      expect(state.loadErrors).toHaveLength(0);
    });
  });

  describe('outdated copy of a built-in type', () => {
    const outdated = `
kind: NodeDef
apiVersion: v1
metadata:
  name: service
  namespace: compute
  version: "0.0.1"
  displayName: Old Service
  description: old
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;
    const warned = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.some((c) => JSON.stringify(c).includes('older copy of the built-in type compute/service'));

    it('initialize warns and the built-in resolves', async () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const fs = new InMemoryFileSystem();
      fs.seed({ '.archcanvas/nodedefs/old.yaml': outdated });
      await useRegistryStore.getState().initialize(fs);
      expect(warned(spy)).toBe(true);
      expect(useRegistryStore.getState().loadWarnings.map((w) => w.file)).toEqual(['old.yaml']);
      expect(useRegistryStore.getState().resolve('compute/service')?.metadata.version).not.toBe('0.0.1');
      spy.mockRestore();
    });

    it('reloadProjectLocal warns too', async () => {
      const fs = new InMemoryFileSystem();
      await useRegistryStore.getState().initialize(fs);
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fs.seed({ '.archcanvas/nodedefs/old.yaml': outdated });
      await useRegistryStore.getState().reloadProjectLocal(fs);
      expect(warned(spy)).toBe(true);
      expect(useRegistryStore.getState().loadWarnings.map((w) => w.file)).toEqual(['old.yaml']);
      spy.mockRestore();
    });
  });

  describe('reloadProjectLocal', () => {
    it('updates counts and registry', async () => {
      const fs = new InMemoryFileSystem();
      // Start with no project-local defs
      await useRegistryStore.getState().initialize(fs);
      expect(useRegistryStore.getState().projectLocalCount).toBe(0);

      // Add a file and reload
      fs.seed({
        '.archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });
      await useRegistryStore.getState().reloadProjectLocal(fs);

      expect(useRegistryStore.getState().projectLocalCount).toBe(1);
      expect(useRegistryStore.getState().projectLocalKeys.has('custom/custom-node')).toBe(true);
    });

    it('surfaces errors in loadErrors without crashing', async () => {
      const fs = new InMemoryFileSystem();
      await useRegistryStore.getState().initialize(fs);

      // Trigger reload with a bad file
      fs.seed({
        '.archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
      });
      await useRegistryStore.getState().reloadProjectLocal(fs);

      const state = useRegistryStore.getState();
      // Should still be ready (previous registry preserved if partial)
      expect(state.status).toBe('ready');
      expect(state.loadErrors.length).toBeGreaterThan(0);
    });

    it('keeps previous registry on full failure', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        '.archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });
      await useRegistryStore.getState().initialize(fs);
      const prevCount = useRegistryStore.getState().list().length;

      // The project's folder starts failing on exists
      vi.spyOn(fs, 'exists').mockRejectedValue(new Error('disk error'));

      await useRegistryStore.getState().reloadProjectLocal(fs);

      // Previous registry should still work
      expect(useRegistryStore.getState().list().length).toBe(prevCount);
      expect(useRegistryStore.getState().loadErrors).toHaveLength(1);
      expect(useRegistryStore.getState().loadErrors[0].file).toBe('(reload)');
    });

    it('preserves remoteInstalledKeys across reload (regression test)', async () => {
      const fs = new InMemoryFileSystem();

      // Seed a lockfile that marks community/kubernetes-deployment as remote
      const lockfileYaml = [
        '# Auto-generated by ArchCanvas',
        'lockfileVersion: 1',
        "resolvedAt: '2026-01-01T00:00:00.000Z'",
        'entries:',
        '  community/kubernetes-deployment:',
        "    version: '1.0.0'",
        '    source: remote',
      ].join('\n');
      fs.seed({
        '.archcanvas/nodedefs/community-kubernetes-deployment.yaml': remoteNodeDefYaml,
        '.archcanvas/registry.lock.yaml': lockfileYaml,
      });

      await useRegistryStore.getState().initialize(fs);
      expect(useRegistryStore.getState().remoteInstalledCount).toBe(1);

      // Reload should preserve the remote classification
      await useRegistryStore.getState().reloadProjectLocal(fs);
      expect(useRegistryStore.getState().remoteInstalledCount).toBe(1);
      expect(useRegistryStore.getState().remoteInstalledKeys.has('community/kubernetes-deployment')).toBe(true);
    });

    it('populates remoteInstalledVersions from lockfile entries with source:remote', async () => {
      const fs = new InMemoryFileSystem();
      const lockfileYaml = [
        '# Auto-generated by ArchCanvas',
        'lockfileVersion: 1',
        "resolvedAt: '2026-01-01T00:00:00.000Z'",
        'entries:',
        '  community/kubernetes-deployment:',
        "    version: '1.0.0'",
        '    source: remote',
      ].join('\n');
      fs.seed({
        '.archcanvas/nodedefs/community-kubernetes-deployment.yaml': remoteNodeDefYaml,
        '.archcanvas/registry.lock.yaml': lockfileYaml,
      });

      await useRegistryStore.getState().initialize(fs);

      const state = useRegistryStore.getState();
      expect(state.remoteInstalledVersions.get('community/kubernetes-deployment')).toBe('1.0.0');
    });
  });

  describe('installRemoteNodeDef', () => {
    it('downloads, writes, and reloads so the def is resolvable', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeDetailResponse(remoteNodeDefBlob),
      }));

      const fs = new InMemoryFileSystem();
      await useRegistryStore.getState().initialize(fs);

      const summary = {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
        displayName: 'Kubernetes Deployment',
      };

      await useRegistryStore.getState().installRemoteNodeDef(fs, summary);

      // Should now be resolvable
      const def = useRegistryStore.getState().resolve('community/kubernetes-deployment');
      expect(def).toBeDefined();
      expect(def?.metadata.name).toBe('kubernetes-deployment');
    });

    it('after install, remoteInstalledKeys contains the installed key', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => makeDetailResponse(remoteNodeDefBlob),
      }));

      const fs = new InMemoryFileSystem();
      await useRegistryStore.getState().initialize(fs);

      const summary = {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
      };

      await useRegistryStore.getState().installRemoteNodeDef(fs, summary);

      const state = useRegistryStore.getState();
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
      await useRegistryStore.getState().initialize(fs);

      const summary = {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
      };

      await expect(
        useRegistryStore.getState().installRemoteNodeDef(fs, summary),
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
      await useRegistryStore.getState().initialize(fs);
      await useRegistryStore.getState().installRemoteNodeDef(fs, {
        namespace: 'community',
        name: 'kubernetes-deployment',
        latestVer: '1.0.0',
      });
      return fs;
    }

    it('removes the file from disk', async () => {
      const fs = await installFixture();
      const filePath = '.archcanvas/nodedefs/community-kubernetes-deployment.yaml';
      expect(await fs.exists(filePath)).toBe(true);

      await useRegistryStore.getState().uninstallRemoteNodeDef(
        fs, 'community', 'kubernetes-deployment',
      );

      expect(await fs.exists(filePath)).toBe(false);
    });

    it('removes the lockfile entry', async () => {
      const fs = await installFixture();
      expect(useRegistryStore.getState().lockfile?.entries['community/kubernetes-deployment']).toBeDefined();

      await useRegistryStore.getState().uninstallRemoteNodeDef(
        fs, 'community', 'kubernetes-deployment',
      );

      expect(useRegistryStore.getState().lockfile?.entries['community/kubernetes-deployment']).toBeUndefined();
    });

    it('reloads registry so the def is no longer resolvable', async () => {
      const fs = await installFixture();
      expect(useRegistryStore.getState().resolve('community/kubernetes-deployment')).toBeDefined();

      await useRegistryStore.getState().uninstallRemoteNodeDef(
        fs, 'community', 'kubernetes-deployment',
      );

      expect(useRegistryStore.getState().resolve('community/kubernetes-deployment')).toBeUndefined();
      expect(useRegistryStore.getState().remoteInstalledKeys.has('community/kubernetes-deployment')).toBe(false);
    });

    it('clears any availableUpdates entry for the uninstalled key', async () => {
      const fs = await installFixture();
      // Simulate an in-flight update notification for this key
      useRegistryStore.setState({
        availableUpdates: new Map([['community/kubernetes-deployment', '1.1.0']]),
      });

      await useRegistryStore.getState().uninstallRemoteNodeDef(
        fs, 'community', 'kubernetes-deployment',
      );

      expect(useRegistryStore.getState().availableUpdates.has('community/kubernetes-deployment')).toBe(false);
    });

    it('is tolerant of an already-missing file (lockfile cleanup still runs)', async () => {
      const fs = await installFixture();
      const filePath = '.archcanvas/nodedefs/community-kubernetes-deployment.yaml';
      // External actor removed the file; lockfile still references it
      await fs.deleteFile(filePath);

      await expect(
        useRegistryStore.getState().uninstallRemoteNodeDef(
          fs, 'community', 'kubernetes-deployment',
        ),
      ).resolves.toBeUndefined();

      expect(useRegistryStore.getState().lockfile?.entries['community/kubernetes-deployment']).toBeUndefined();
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

      useRegistryStore.setState({
        remoteInstalledVersions: new Map([['community/kubernetes-deployment', '1.0.0']]),
      });

      await useRegistryStore.getState().checkForUpdates();

      const state = useRegistryStore.getState();
      expect(state.availableUpdates.get('community/kubernetes-deployment')).toBe('2.0.0');
      expect(state.updatesCheckStatus).toBe('done');
    });

    it('marks the check as failed, keeping the updates it already knew, when the registry cannot be reached', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

      useRegistryStore.setState({
        remoteInstalledVersions: new Map([['community/kubernetes-deployment', '1.0.0']]),
        availableUpdates: new Map([['community/kubernetes-deployment', '2.0.0']]),
      });

      await expect(useRegistryStore.getState().checkForUpdates()).resolves.toBeUndefined();

      const state = useRegistryStore.getState();
      expect(state.updatesCheckStatus).toBe('error');
      expect(state.availableUpdates.get('community/kubernetes-deployment')).toBe('2.0.0');
    });

    it('is a no-op when there are no remote entries installed', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      useRegistryStore.setState({ remoteInstalledVersions: new Map() });

      await useRegistryStore.getState().checkForUpdates();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(useRegistryStore.getState().availableUpdates.size).toBe(0);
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
        '.archcanvas/nodedefs/community-kubernetes-deployment.yaml': remoteYaml.replace('2.0.0', '1.0.0'),
        '.archcanvas/registry.lock.yaml': lockfileYaml,
      });

      // Mock fetch: first call hits the detail endpoint (for downloadAndInstallNodeDef),
      // subsequent calls (checkForUpdates) return empty updates
      const remoteBlob = { ...remoteNodeDefBlob, metadata: { ...remoteNodeDefBlob.metadata, version: '2.0.0' } };
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => makeDetailResponse(remoteBlob, '2.0.0') })
        .mockResolvedValue({ ok: true, json: async () => ({ updates: [] }) })
      );

      useRegistryStore.setState({
        availableUpdates: new Map([['community/kubernetes-deployment', '2.0.0']]),
        pinnedVersions: new Map(),
      });

      await useRegistryStore.getState().applyUpdate(fs, 'community', 'kubernetes-deployment');

      const state = useRegistryStore.getState();
      expect(state.availableUpdates.has('community/kubernetes-deployment')).toBe(false);
      expect(state.pinnedVersions.has('community/kubernetes-deployment')).toBe(false);
    });
  });

  describe('dismissUpdate', () => {
    it('adds the entry to pinnedVersions and persists to localStorage', () => {
      localStorageMock.clear();
      useRegistryStore.setState({ pinnedVersions: new Map() });

      useRegistryStore.getState().dismissUpdate('community/kubernetes-deployment', '2.0.0');

      const state = useRegistryStore.getState();
      expect(state.pinnedVersions.get('community/kubernetes-deployment')).toBe('2.0.0');

      const stored = JSON.parse(localStorageMock.getItem('archcanvas:registry-pinned-versions') ?? '{}');
      expect(stored['community/kubernetes-deployment']).toBe('2.0.0');
    });
  });

  describe('effectiveUpdateCount', () => {
    it('excludes pinned entries from update count', () => {
      useRegistryStore.setState({
        availableUpdates: new Map([
          ['ns/a', '2.0.0'],
          ['ns/b', '3.0.0'],
        ]),
        pinnedVersions: new Map([['ns/a', '2.0.0']]), // ns/a is pinned to latest
      });

      const { availableUpdates, pinnedVersions } = useRegistryStore.getState();
      const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);

      expect(effectiveUpdateCount).toBe(1); // only ns/b is unpinned
    });

    it('re-shows badge after newer version available despite existing pin', () => {
      useRegistryStore.setState({
        availableUpdates: new Map([
          ['ns/a', '3.0.0'], // registry now has v3
        ]),
        pinnedVersions: new Map([['ns/a', '2.0.0']]), // user dismissed v2
      });

      const { availableUpdates, pinnedVersions } = useRegistryStore.getState();
      const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);

      // Pin is for v2 but latest is v3, so badge should show
      expect(effectiveUpdateCount).toBe(1);
    });
  });
});

describe('registryStore — inherited types', () => {
  const def = (name: string, description: string) => `
kind: NodeDef
apiVersion: v1
metadata:
  name: ${name}
  namespace: custom
  version: "1.0.0"
  displayName: ${name}
  description: ${description}
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;
  const own = def('shared', 'the project own');

  beforeEach(() => {
    useRegistryStore.setState({ registry: null, status: 'idle', inherited: new Map() });
  });

  /** Defs as a base's `.archcanvas/nodedefs/` loads them, through the same registry path. */
  async function inheritedFrom(yaml: Record<string, string>) {
    const base = new InMemoryFileSystem();
    base.seed(Object.fromEntries(Object.entries(yaml).map(([f, c]) => [`.archcanvas/nodedefs/${f}`, c])));
    const { loadProjectLocal } = await import('@/core/registry');
    return (await loadProjectLocal(base, null)).nodeDefs;
  }

  it("a base project's local nodedef resolves in the extending project", async () => {
    await useRegistryStore.getState().initialize(new InMemoryFileSystem());
    expect(useRegistryStore.getState().resolve('custom/only-in-base')).toBeUndefined();
    useRegistryStore.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    expect(useRegistryStore.getState().resolve('custom/only-in-base')?.metadata.description).toBe('from the base');
    expect(useRegistryStore.getState().resolve('compute/service')).toBeDefined();
  });

  it("the project's own nodedef wins over the base's", async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/shared.yaml': own });
    await useRegistryStore.getState().initialize(fs);
    useRegistryStore.getState().setInherited(await inheritedFrom({ 'shared.yaml': def('shared', 'from the base') }));
    expect(useRegistryStore.getState().resolve('custom/shared')?.metadata.description).toBe('the project own');
  });

  it('inherited types survive initialize and clear with an empty set', async () => {
    useRegistryStore.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    await useRegistryStore.getState().initialize(new InMemoryFileSystem());
    expect(useRegistryStore.getState().resolve('custom/only-in-base')).toBeDefined();
    useRegistryStore.getState().setInherited(new Map());
    expect(useRegistryStore.getState().resolve('custom/only-in-base')).toBeUndefined();
  });

  it('inherited types never enter the lockfile', async () => {
    useRegistryStore.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    await useRegistryStore.getState().initialize(new InMemoryFileSystem());
    expect(Object.keys(useRegistryStore.getState().lockfile?.entries ?? {})).not.toContain('custom/only-in-base');
  });
});

describe('registryStore — type loads', () => {
  const LOCK = '.archcanvas/registry.lock.yaml';
  const typeYaml = (name: string) => validNodeDefYaml.replace('name: custom-node', `name: ${name}`);

  /** A project with one NodeDef of its own, whose reads and writes of a path can be held. */
  class HeldFs extends InMemoryFileSystem {
    private holds = new Map<string, { gate: Promise<void>; reached: () => void }>();
    writeFailure: Error | null = null;

    constructor(typeName: string) {
      super(typeName);
      this.seed({ [`.archcanvas/nodedefs/${typeName}.yaml`]: typeYaml(typeName) });
    }

    /**
     * Holds the next read (or write) of `path`; `reached` resolves once it waits, `release` lets it
     * through. A held read returns the file as it was when the read started.
     */
    hold(kind: 'read' | 'write', path: string) {
      let release!: () => void;
      let reached!: () => void;
      const reachedP = new Promise<void>((r) => (reached = r));
      const gate = new Promise<void>((r) => (release = r));
      this.holds.set(`${kind}:${path}`, { gate, reached });
      return { reached: reachedP, release };
    }

    private async wait(kind: 'read' | 'write', path: string) {
      const h = this.holds.get(`${kind}:${path}`);
      if (!h) return;
      this.holds.delete(`${kind}:${path}`);
      h.reached();
      await h.gate;
    }

    async readFile(path: string): Promise<string> {
      const text = await super.readFile(path);
      await this.wait('read', path);
      return text;
    }

    async writeFile(path: string, content: string): Promise<void> {
      await this.wait('write', path);
      if (this.writeFailure && path === LOCK) throw this.writeFailure;
      return super.writeFile(path, content);
    }
  }

  beforeEach(() => {
    useRegistryStore.setState({ registry: null, status: 'idle', inherited: new Map(), lockfile: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a late result from an earlier open is dropped: the later open's types stay", async () => {
    const a = new HeldFs('from-a');
    const b = new HeldFs('from-b');
    const slowRead = a.hold('read', '.archcanvas/nodedefs/from-a.yaml');

    const first = useRegistryStore.getState().initialize(a);
    await useRegistryStore.getState().initialize(b);
    expect(useRegistryStore.getState().resolve('custom/from-b')).toBeDefined();

    slowRead.release();
    await first;

    const state = useRegistryStore.getState();
    expect(state.resolve('custom/from-b')).toBeDefined();
    expect(state.resolve('custom/from-a')).toBeUndefined();
    expect([...state.projectLocalKeys]).toEqual(['custom/from-b']);
    expect(state.status).toBe('ready');
    expect(await a.exists(LOCK)).toBe(false);
  });

  it("an open replaced by another project's open never starts the earlier project's follow-up work", async () => {
    const a = new HeldFs('from-a');
    const b = new HeldFs('from-b');
    const slowRead = a.hold('read', '.archcanvas/nodedefs/from-a.yaml');
    const sync = vi.spyOn(useRegistryStore.getState(), 'syncOfficialNodeDefs').mockResolvedValue();

    const first = useRegistryStore.getState().initialize(a);
    await slowRead.reached;
    await useRegistryStore.getState().initialize(b);
    slowRead.release();
    await first;

    expect(sync).toHaveBeenCalledWith(b);
    expect(sync).not.toHaveBeenCalledWith(a);
  });

  it('the types are published before a missing lockfile is written', async () => {
    const fs = new HeldFs('own');
    const write = fs.hold('write', LOCK);

    const load = useRegistryStore.getState().initialize(fs);
    await write.reached;
    expect(useRegistryStore.getState().resolve('custom/own')).toBeDefined();
    expect(useRegistryStore.getState().status).toBe('ready');
    expect(useRegistryStore.getState().lockfile?.entries['custom/own']).toBeDefined();

    write.release();
    await load;
    expect(await fs.readFile(LOCK)).toContain('custom/own');
  });

  it('a lockfile that cannot be written leaves the types loaded', async () => {
    const fs = new HeldFs('own');
    fs.writeFailure = new Error('read-only folder');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(useRegistryStore.getState().initialize(fs)).resolves.toBeUndefined();

    expect(useRegistryStore.getState().resolve('custom/own')).toBeDefined();
    expect(useRegistryStore.getState().status).toBe('ready');
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('lockfile'), fs.writeFailure);
  });

  it('a reload of an earlier project that ends after another opens is dropped', async () => {
    const a = new HeldFs('from-a');
    await useRegistryStore.getState().initialize(a);
    const slowRead = a.hold('read', '.archcanvas/nodedefs/from-a.yaml');
    const reload = useRegistryStore.getState().reloadProjectLocal(a);

    const b = new HeldFs('from-b');
    await useRegistryStore.getState().initialize(b);
    slowRead.release();
    await reload;

    expect(useRegistryStore.getState().resolve('custom/from-b')).toBeDefined();
    expect(useRegistryStore.getState().resolve('custom/from-a')).toBeUndefined();
  });

  describe('two loads of the same project', () => {
    const TYPE = '.archcanvas/nodedefs/own.yaml';
    const described = () => useRegistryStore.getState().resolve('custom/own')?.metadata.description;
    const edit = (fs: HeldFs) => fs.seed({ [TYPE]: typeYaml('own').replace('A custom node', 'Edited on disk') });

    it("an open that timed out never lands on top of a newer reload, and still starts the project's follow-up work", async () => {
      const fs = new HeldFs('own');
      const slowRead = fs.hold('read', TYPE);
      const sync = vi.spyOn(useRegistryStore.getState(), 'syncOfficialNodeDefs').mockResolvedValue();

      const open = useRegistryStore.getState().initialize(fs);
      await slowRead.reached;
      edit(fs);
      await useRegistryStore.getState().reloadProjectLocal(fs);
      expect(described()).toBe('Edited on disk');

      slowRead.release();
      await open;

      expect(described()).toBe('Edited on disk');
      expect(useRegistryStore.getState().status).toBe('ready');
      expect(sync).toHaveBeenCalledWith(fs);
    });

    it("an open overtaken by a reload that fails still shows the project's own types", async () => {
      const fs = new HeldFs('own');
      fs.writeFailure = new Error('read-only folder'); // the reload writes the lockfile before it publishes
      const slowRead = fs.hold('read', TYPE);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const open = useRegistryStore.getState().initialize(fs);
      await slowRead.reached;
      await useRegistryStore.getState().reloadProjectLocal(fs);
      expect(useRegistryStore.getState().loadErrors.map((e) => e.file)).toEqual(['(reload)']);

      slowRead.release();
      await open;

      expect(described()).toBe('A custom node');
      expect(useRegistryStore.getState().status).toBe('ready');
    });

    it("of two reloads, the newer one's result stays whichever finishes last", async () => {
      const fs = new HeldFs('own');
      await useRegistryStore.getState().initialize(fs);
      const slowRead = fs.hold('read', TYPE);

      const older = useRegistryStore.getState().reloadProjectLocal(fs);
      await slowRead.reached;
      edit(fs);
      await useRegistryStore.getState().reloadProjectLocal(fs);
      slowRead.release();
      await older;

      expect(described()).toBe('Edited on disk');
    });

    it('a reload of a project other than the open one is ignored', async () => {
      const a = new HeldFs('from-a');
      const b = new HeldFs('from-b');
      await useRegistryStore.getState().initialize(b);

      await useRegistryStore.getState().reloadProjectLocal(a);

      expect(useRegistryStore.getState().resolve('custom/from-a')).toBeUndefined();
      expect(useRegistryStore.getState().resolve('custom/from-b')).toBeDefined();
    });
  });
});
