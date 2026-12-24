import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { computeEffectiveUpdateCount } from '@/store/registryStore';
import * as registryService from '@/shell/registryService';
import { startRegistryService, useRegistryStatusStore } from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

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

describe('registryStore', () => {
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('before initialization — safe no-ops', () => {
    it('resolve returns undefined', () => {
      expect(currentSession().types.getState().resolve('compute/service')).toBeUndefined();
    });

    it('list returns empty array', () => {
      expect(currentSession().types.getState().list()).toEqual([]);
    });

    it('search returns empty array', () => {
      expect(currentSession().types.getState().search('service')).toEqual([]);
    });

    it('listByNamespace returns empty array', () => {
      expect(currentSession().types.getState().listByNamespace('compute')).toEqual([]);
    });

    it('initial status is idle', () => {
      expect(currentSession().types.getState().status).toBe('idle');
    });
  });

  describe('initialize', () => {
    it('transitions from idle → loading → ready', async () => {
      // Capture all status values seen during the lifecycle
      const statusHistory: string[] = [currentSession().types.getState().status];
      const unsub = currentSession().types.subscribe((state) => {
        statusHistory.push(state.status);
      });

      await currentSession().types.getState().initialize();
      unsub();

      // Verify correct ordering: idle → loading → ready
      const idleIdx = statusHistory.indexOf('idle');
      const loadingIdx = statusHistory.indexOf('loading');
      const readyIdx = statusHistory.indexOf('ready');
      expect(idleIdx).toBeLessThan(loadingIdx);
      expect(loadingIdx).toBeLessThan(readyIdx);
      // Final state must be ready
      expect(currentSession().types.getState().status).toBe('ready');
    });

    it('populates registry after initialization', async () => {
      await currentSession().types.getState().initialize();
      expect(currentSession().types.getState().registry).not.toBeNull();
    });

    it('accepts optional fs parameter without error (forward-compat)', async () => {
      await expect(currentSession().types.getState().initialize(undefined)).resolves.toBeUndefined();
    });
  });

  describe('after initialization', () => {
    beforeEach(async () => {
      await currentSession().types.getState().initialize();
    });

    describe('list', () => {
      it('returns all 40 built-in NodeDefs', () => {
        const defs = currentSession().types.getState().list();
        expect(defs).toHaveLength(40);
      });

      it('returns NodeDef objects with metadata', () => {
        const defs = currentSession().types.getState().list();
        expect(defs[0]).toHaveProperty('metadata');
        expect(defs[0].metadata).toHaveProperty('name');
        expect(defs[0].metadata).toHaveProperty('namespace');
      });
    });

    describe('resolve', () => {
      it('returns a NodeDef for known built-in type', () => {
        const def = currentSession().types.getState().resolve('compute/service');
        expect(def).toBeDefined();
        expect(def?.metadata.namespace).toBe('compute');
        expect(def?.metadata.name).toBe('service');
      });

      it('returns undefined for unknown type', () => {
        expect(currentSession().types.getState().resolve('nonexistent/type')).toBeUndefined();
      });

      it('returns undefined for empty string', () => {
        expect(currentSession().types.getState().resolve('')).toBeUndefined();
      });
    });

    describe('search', () => {
      it('finds matching defs by name substring', () => {
        const results = currentSession().types.getState().search('service');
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
        expect(currentSession().types.getState().search('zzznomatch999')).toEqual([]);
      });

      it('search is case-insensitive', () => {
        const lower = currentSession().types.getState().search('service');
        const upper = currentSession().types.getState().search('SERVICE');
        expect(lower).toHaveLength(upper.length);
      });
    });

    describe('listByNamespace', () => {
      it('filters defs by namespace', () => {
        const results = currentSession().types.getState().listByNamespace('compute');
        expect(results.length).toBeGreaterThan(0);
        for (const def of results) {
          expect(def.metadata.namespace).toBe('compute');
        }
      });

      it('returns empty array for unknown namespace', () => {
        expect(currentSession().types.getState().listByNamespace('nonexistent')).toEqual([]);
      });

      it('results from all namespaces add up to full list', () => {
        const all = currentSession().types.getState().list();
        const namespaces = [...new Set(all.map((d) => d.metadata.namespace))];
        const total = namespaces.reduce(
          (sum, ns) => sum + currentSession().types.getState().listByNamespace(ns).length,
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
        'archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });

      await currentSession().types.getState().initialize(fs);

      const state = currentSession().types.getState();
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
        'archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
      });

      await currentSession().types.getState().initialize(fs);

      const state = currentSession().types.getState();
      expect(state.status).toBe('ready');
      expect(state.projectLocalCount).toBe(0);
      expect(state.loadErrors.length).toBeGreaterThan(0);
      expect(state.loadErrors[0].file).toBe('bad.yaml');
    });

    it('detects overrides when project-local shadows builtin', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/nodedefs/service.yaml': overrideNodeDefYaml,
      });

      await currentSession().types.getState().initialize(fs);

      const state = currentSession().types.getState();
      expect(state.overrides.length).toBeGreaterThan(0);
    });

    it('initializes cleanly when archcanvas/nodedefs/ does not exist', async () => {
      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);

      const state = currentSession().types.getState();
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
      fs.seed({ 'archcanvas/nodedefs/old.yaml': outdated });
      await currentSession().types.getState().initialize(fs);
      expect(warned(spy)).toBe(true);
      expect(currentSession().types.getState().loadWarnings.map((w) => w.file)).toEqual(['old.yaml']);
      expect(currentSession().types.getState().resolve('compute/service')?.metadata.version).not.toBe('0.0.1');
      spy.mockRestore();
    });

    it('reloadProjectLocal warns too', async () => {
      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fs.seed({ 'archcanvas/nodedefs/old.yaml': outdated });
      await currentSession().types.getState().reloadProjectLocal(fs);
      expect(warned(spy)).toBe(true);
      expect(currentSession().types.getState().loadWarnings.map((w) => w.file)).toEqual(['old.yaml']);
      spy.mockRestore();
    });
  });

  describe('reloadProjectLocal', () => {
    it('updates counts and registry', async () => {
      const fs = new InMemoryFileSystem();
      // Start with no project-local defs
      await currentSession().types.getState().initialize(fs);
      expect(currentSession().types.getState().projectLocalCount).toBe(0);

      // Add a file and reload
      fs.seed({
        'archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });
      await currentSession().types.getState().reloadProjectLocal(fs);

      expect(currentSession().types.getState().projectLocalCount).toBe(1);
      expect(currentSession().types.getState().projectLocalKeys.has('custom/custom-node')).toBe(true);
    });

    it('surfaces errors in loadErrors without crashing', async () => {
      const fs = new InMemoryFileSystem();
      await currentSession().types.getState().initialize(fs);

      // Trigger reload with a bad file
      fs.seed({
        'archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
      });
      await currentSession().types.getState().reloadProjectLocal(fs);

      const state = currentSession().types.getState();
      // Should still be ready (previous registry preserved if partial)
      expect(state.status).toBe('ready');
      expect(state.loadErrors.length).toBeGreaterThan(0);
    });

    it('keeps previous registry on full failure', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });
      await currentSession().types.getState().initialize(fs);
      const prevCount = currentSession().types.getState().list().length;

      // The project's folder starts failing on exists
      vi.spyOn(fs, 'exists').mockRejectedValue(new Error('disk error'));

      await currentSession().types.getState().reloadProjectLocal(fs);

      // Previous registry should still work
      expect(currentSession().types.getState().list().length).toBe(prevCount);
      expect(currentSession().types.getState().loadErrors).toHaveLength(1);
      expect(currentSession().types.getState().loadErrors[0].file).toBe('(reload)');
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
        'archcanvas/nodedefs/community-kubernetes-deployment.yaml': remoteNodeDefYaml,
        'archcanvas/registry.lock.yaml': lockfileYaml,
      });

      await currentSession().types.getState().initialize(fs);
      expect(currentSession().types.getState().remoteInstalledCount).toBe(1);

      // Reload should preserve the remote classification
      await currentSession().types.getState().reloadProjectLocal(fs);
      expect(currentSession().types.getState().remoteInstalledCount).toBe(1);
      expect(currentSession().types.getState().remoteInstalledKeys.has('community/kubernetes-deployment')).toBe(true);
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
        'archcanvas/nodedefs/community-kubernetes-deployment.yaml': remoteNodeDefYaml,
        'archcanvas/registry.lock.yaml': lockfileYaml,
      });

      await currentSession().types.getState().initialize(fs);

      const state = currentSession().types.getState();
      expect(state.remoteInstalledVersions.get('community/kubernetes-deployment')).toBe('1.0.0');
    });
  });

  describe('effectiveUpdateCount', () => {
    it('excludes pinned entries from update count', () => {
      currentSession().types.setState({
        availableUpdates: new Map([
          ['ns/a', '2.0.0'],
          ['ns/b', '3.0.0'],
        ]),
      });
      useRegistryStatusStore.setState({ pinnedVersions: new Map([['ns/a', '2.0.0']]) }); // ns/a is pinned to latest

      const { availableUpdates } = currentSession().types.getState();
      const { pinnedVersions } = useRegistryStatusStore.getState();
      const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);

      expect(effectiveUpdateCount).toBe(1); // only ns/b is unpinned
    });

    it('re-shows badge after newer version available despite existing pin', () => {
      currentSession().types.setState({
        availableUpdates: new Map([
          ['ns/a', '3.0.0'], // registry now has v3
        ]),
      });
      useRegistryStatusStore.setState({ pinnedVersions: new Map([['ns/a', '2.0.0']]) }); // user dismissed v2

      const { availableUpdates } = currentSession().types.getState();
      const { pinnedVersions } = useRegistryStatusStore.getState();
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
    currentSession().types.setState({ registry: null, status: 'idle', inherited: new Map() });
  });

  /** Defs as a base's `archcanvas/nodedefs/` loads them, through the same registry path. */
  async function inheritedFrom(yaml: Record<string, string>) {
    const base = new InMemoryFileSystem();
    base.seed(Object.fromEntries(Object.entries(yaml).map(([f, c]) => [`archcanvas/nodedefs/${f}`, c])));
    const { loadProjectLocal } = await import('@/core/registry');
    return (await loadProjectLocal(base, null)).nodeDefs;
  }

  it("a base project's local nodedef resolves in the extending project", async () => {
    await currentSession().types.getState().initialize(new InMemoryFileSystem());
    expect(currentSession().types.getState().resolve('custom/only-in-base')).toBeUndefined();
    currentSession().types.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    expect(currentSession().types.getState().resolve('custom/only-in-base')?.metadata.description).toBe('from the base');
    expect(currentSession().types.getState().resolve('compute/service')).toBeDefined();
  });

  it("the project's own nodedef wins over the base's", async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/nodedefs/shared.yaml': own });
    await currentSession().types.getState().initialize(fs);
    currentSession().types.getState().setInherited(await inheritedFrom({ 'shared.yaml': def('shared', 'from the base') }));
    expect(currentSession().types.getState().resolve('custom/shared')?.metadata.description).toBe('the project own');
  });

  it('inherited types survive initialize and clear with an empty set', async () => {
    currentSession().types.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    await currentSession().types.getState().initialize(new InMemoryFileSystem());
    expect(currentSession().types.getState().resolve('custom/only-in-base')).toBeDefined();
    currentSession().types.getState().setInherited(new Map());
    expect(currentSession().types.getState().resolve('custom/only-in-base')).toBeUndefined();
  });

  it('inherited types never enter the lockfile', async () => {
    currentSession().types.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    await currentSession().types.getState().initialize(new InMemoryFileSystem());
    expect(Object.keys(currentSession().types.getState().lockfile?.entries ?? {})).not.toContain('custom/only-in-base');
  });
});

describe('registryStore — type loads', () => {
  const LOCK = 'archcanvas/registry.lock.yaml';
  const typeYaml = (name: string) => validNodeDefYaml.replace('name: custom-node', `name: ${name}`);

  /** A project with one NodeDef of its own, whose reads and writes of a path can be held. */
  class HeldFs extends InMemoryFileSystem {
    private holds = new Map<string, { gate: Promise<void>; reached: () => void }>();
    writeFailure: Error | null = null;

    constructor(typeName: string) {
      super(typeName);
      this.seed({ [`archcanvas/nodedefs/${typeName}.yaml`]: typeYaml(typeName) });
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
    currentSession().types.setState({ registry: null, status: 'idle', inherited: new Map(), lockfile: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a late result from an earlier open is dropped: the later open's types stay", async () => {
    const a = new HeldFs('from-a');
    const b = new HeldFs('from-b');
    const slowRead = a.hold('read', 'archcanvas/nodedefs/from-a.yaml');

    const first = currentSession().types.getState().initialize(a);
    await currentSession().types.getState().initialize(b);
    expect(currentSession().types.getState().resolve('custom/from-b')).toBeDefined();

    slowRead.release();
    await first;

    const state = currentSession().types.getState();
    expect(state.resolve('custom/from-b')).toBeDefined();
    expect(state.resolve('custom/from-a')).toBeUndefined();
    expect([...state.projectLocalKeys]).toEqual(['custom/from-b']);
    expect(state.status).toBe('ready');
    expect(await a.exists(LOCK)).toBe(false);
  });

  it("an open replaced by another project's open never starts the earlier project's follow-up work", async () => {
    const a = new HeldFs('from-a');
    const b = new HeldFs('from-b');
    const slowRead = a.hold('read', 'archcanvas/nodedefs/from-a.yaml');
    // The follow-up work is the registry service's, started by the store's load signal.
    const sync = vi.spyOn(registryService, 'syncOfficialNodeDefs').mockResolvedValue();
    const stopService = startRegistryService();
    try {
      const first = currentSession().types.getState().initialize(a);
      await slowRead.reached;
      await currentSession().types.getState().initialize(b);
      slowRead.release();
      await first;

      const synced = sync.mock.calls.find((c) => c[1] === b);
      expect(synced).toBeDefined();
      expect(synced![0]).toBe(currentSession());
      expect(sync).not.toHaveBeenCalledWith(expect.anything(), a);
    } finally {
      stopService();
    }
  });

  it('the types are published before a missing lockfile is written', async () => {
    const fs = new HeldFs('own');
    const write = fs.hold('write', LOCK);

    const load = currentSession().types.getState().initialize(fs);
    await write.reached;
    expect(currentSession().types.getState().resolve('custom/own')).toBeDefined();
    expect(currentSession().types.getState().status).toBe('ready');
    expect(currentSession().types.getState().lockfile?.entries['custom/own']).toBeDefined();

    write.release();
    await load;
    expect(await fs.readFile(LOCK)).toContain('custom/own');
  });

  it('a lockfile that cannot be written leaves the types loaded', async () => {
    const fs = new HeldFs('own');
    fs.writeFailure = new Error('read-only folder');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(currentSession().types.getState().initialize(fs)).resolves.toBeUndefined();

    expect(currentSession().types.getState().resolve('custom/own')).toBeDefined();
    expect(currentSession().types.getState().status).toBe('ready');
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('lockfile'), fs.writeFailure);
  });

  it('a reload of an earlier project that ends after another opens is dropped', async () => {
    const a = new HeldFs('from-a');
    await currentSession().types.getState().initialize(a);
    const slowRead = a.hold('read', 'archcanvas/nodedefs/from-a.yaml');
    const reload = currentSession().types.getState().reloadProjectLocal(a);

    const b = new HeldFs('from-b');
    await currentSession().types.getState().initialize(b);
    slowRead.release();
    await reload;

    expect(currentSession().types.getState().resolve('custom/from-b')).toBeDefined();
    expect(currentSession().types.getState().resolve('custom/from-a')).toBeUndefined();
  });

  describe('two loads of the same project', () => {
    const TYPE = 'archcanvas/nodedefs/own.yaml';
    const described = () => currentSession().types.getState().resolve('custom/own')?.metadata.description;
    const edit = (fs: HeldFs) => fs.seed({ [TYPE]: typeYaml('own').replace('A custom node', 'Edited on disk') });

    it("an open that timed out never lands on top of a newer reload, and still starts the project's follow-up work", async () => {
      const fs = new HeldFs('own');
      const slowRead = fs.hold('read', TYPE);
      // The follow-up work is the registry service's, started by the store's load signal.
      const sync = vi.spyOn(registryService, 'syncOfficialNodeDefs').mockResolvedValue();
      const stopService = startRegistryService();
      try {
        const open = currentSession().types.getState().initialize(fs);
        await slowRead.reached;
        edit(fs);
        await currentSession().types.getState().reloadProjectLocal(fs);
        expect(described()).toBe('Edited on disk');

        slowRead.release();
        await open;

        expect(described()).toBe('Edited on disk');
        expect(currentSession().types.getState().status).toBe('ready');
        const synced = sync.mock.calls.find((c) => c[1] === fs);
        expect(synced).toBeDefined();
        expect(synced![0]).toBe(currentSession());
      } finally {
        stopService();
      }
    });

    it("an open overtaken by a reload that fails still shows the project's own types", async () => {
      const fs = new HeldFs('own');
      fs.writeFailure = new Error('read-only folder'); // the reload writes the lockfile before it publishes
      const slowRead = fs.hold('read', TYPE);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const open = currentSession().types.getState().initialize(fs);
      await slowRead.reached;
      await currentSession().types.getState().reloadProjectLocal(fs);
      expect(currentSession().types.getState().loadErrors.map((e) => e.file)).toEqual(['(reload)']);

      slowRead.release();
      await open;

      expect(described()).toBe('A custom node');
      expect(currentSession().types.getState().status).toBe('ready');
    });

    it("of two reloads, the newer one's result stays whichever finishes last", async () => {
      const fs = new HeldFs('own');
      await currentSession().types.getState().initialize(fs);
      const slowRead = fs.hold('read', TYPE);

      const older = currentSession().types.getState().reloadProjectLocal(fs);
      await slowRead.reached;
      edit(fs);
      await currentSession().types.getState().reloadProjectLocal(fs);
      slowRead.release();
      await older;

      expect(described()).toBe('Edited on disk');
    });

    it('a reload of a project other than the open one is ignored', async () => {
      const a = new HeldFs('from-a');
      const b = new HeldFs('from-b');
      await currentSession().types.getState().initialize(b);

      await currentSession().types.getState().reloadProjectLocal(a);

      expect(currentSession().types.getState().resolve('custom/from-a')).toBeUndefined();
      expect(currentSession().types.getState().resolve('custom/from-b')).toBeDefined();
    });
  });
});
