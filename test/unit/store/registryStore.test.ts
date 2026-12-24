import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { computeEffectiveUpdateCount } from '@/store/registryStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { Session } from '@/session';
import { createTestSession } from '../../helpers/session';

// The types store on a session of the test's own. The loads that start the registry service's follow-up work,
// which follows the website's session, are in registryStore.shell.test.ts.

let session: Session;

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
    session = createTestSession();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('before initialization — safe no-ops', () => {
    it('resolve returns undefined', () => {
      expect(session.types.getState().resolve('compute/service')).toBeUndefined();
    });

    it('list returns empty array', () => {
      expect(session.types.getState().list()).toEqual([]);
    });

    it('search returns empty array', () => {
      expect(session.types.getState().search('service')).toEqual([]);
    });

    it('listByNamespace returns empty array', () => {
      expect(session.types.getState().listByNamespace('compute')).toEqual([]);
    });

    it('initial status is idle', () => {
      expect(session.types.getState().status).toBe('idle');
    });
  });

  describe('initialize', () => {
    it('transitions from idle → loading → ready', async () => {
      // Capture all status values seen during the lifecycle
      const statusHistory: string[] = [session.types.getState().status];
      const unsub = session.types.subscribe((state) => {
        statusHistory.push(state.status);
      });

      await session.types.getState().initialize();
      unsub();

      // Verify correct ordering: idle → loading → ready
      const idleIdx = statusHistory.indexOf('idle');
      const loadingIdx = statusHistory.indexOf('loading');
      const readyIdx = statusHistory.indexOf('ready');
      expect(idleIdx).toBeLessThan(loadingIdx);
      expect(loadingIdx).toBeLessThan(readyIdx);
      // Final state must be ready
      expect(session.types.getState().status).toBe('ready');
    });

    it('populates registry after initialization', async () => {
      await session.types.getState().initialize();
      expect(session.types.getState().registry).not.toBeNull();
    });

    it('accepts optional fs parameter without error (forward-compat)', async () => {
      await expect(session.types.getState().initialize(undefined)).resolves.toBeUndefined();
    });
  });

  describe('after initialization', () => {
    beforeEach(async () => {
      await session.types.getState().initialize();
    });

    describe('list', () => {
      it('returns all 40 built-in NodeDefs', () => {
        const defs = session.types.getState().list();
        expect(defs).toHaveLength(40);
      });

      it('returns NodeDef objects with metadata', () => {
        const defs = session.types.getState().list();
        expect(defs[0]).toHaveProperty('metadata');
        expect(defs[0].metadata).toHaveProperty('name');
        expect(defs[0].metadata).toHaveProperty('namespace');
      });
    });

    describe('resolve', () => {
      it('returns a NodeDef for known built-in type', () => {
        const def = session.types.getState().resolve('compute/service');
        expect(def).toBeDefined();
        expect(def?.metadata.namespace).toBe('compute');
        expect(def?.metadata.name).toBe('service');
      });

      it('returns undefined for unknown type', () => {
        expect(session.types.getState().resolve('nonexistent/type')).toBeUndefined();
      });

      it('returns undefined for empty string', () => {
        expect(session.types.getState().resolve('')).toBeUndefined();
      });
    });

    describe('search', () => {
      it('finds matching defs by name substring', () => {
        const results = session.types.getState().search('service');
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
        expect(session.types.getState().search('zzznomatch999')).toEqual([]);
      });

      it('search is case-insensitive', () => {
        const lower = session.types.getState().search('service');
        const upper = session.types.getState().search('SERVICE');
        expect(lower).toHaveLength(upper.length);
      });
    });

    describe('listByNamespace', () => {
      it('filters defs by namespace', () => {
        const results = session.types.getState().listByNamespace('compute');
        expect(results.length).toBeGreaterThan(0);
        for (const def of results) {
          expect(def.metadata.namespace).toBe('compute');
        }
      });

      it('returns empty array for unknown namespace', () => {
        expect(session.types.getState().listByNamespace('nonexistent')).toEqual([]);
      });

      it('results from all namespaces add up to full list', () => {
        const all = session.types.getState().list();
        const namespaces = [...new Set(all.map((d) => d.metadata.namespace))];
        const total = namespaces.reduce(
          (sum, ns) => sum + session.types.getState().listByNamespace(ns).length,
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

      await session.types.getState().initialize(fs);

      const state = session.types.getState();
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

      await session.types.getState().initialize(fs);

      const state = session.types.getState();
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

      await session.types.getState().initialize(fs);

      const state = session.types.getState();
      expect(state.overrides.length).toBeGreaterThan(0);
    });

    it('initializes cleanly when archcanvas/nodedefs/ does not exist', async () => {
      const fs = new InMemoryFileSystem();
      await session.types.getState().initialize(fs);

      const state = session.types.getState();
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
      await session.types.getState().initialize(fs);
      expect(warned(spy)).toBe(true);
      expect(session.types.getState().loadWarnings.map((w) => w.file)).toEqual(['old.yaml']);
      expect(session.types.getState().resolve('compute/service')?.metadata.version).not.toBe('0.0.1');
      spy.mockRestore();
    });

    it('reloadProjectLocal warns too', async () => {
      const fs = new InMemoryFileSystem();
      await session.types.getState().initialize(fs);
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fs.seed({ 'archcanvas/nodedefs/old.yaml': outdated });
      await session.types.getState().reloadProjectLocal(fs);
      expect(warned(spy)).toBe(true);
      expect(session.types.getState().loadWarnings.map((w) => w.file)).toEqual(['old.yaml']);
      spy.mockRestore();
    });
  });

  describe('reloadProjectLocal', () => {
    it('updates counts and registry', async () => {
      const fs = new InMemoryFileSystem();
      // Start with no project-local defs
      await session.types.getState().initialize(fs);
      expect(session.types.getState().projectLocalCount).toBe(0);

      // Add a file and reload
      fs.seed({
        'archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });
      await session.types.getState().reloadProjectLocal(fs);

      expect(session.types.getState().projectLocalCount).toBe(1);
      expect(session.types.getState().projectLocalKeys.has('custom/custom-node')).toBe(true);
    });

    it('surfaces errors in loadErrors without crashing', async () => {
      const fs = new InMemoryFileSystem();
      await session.types.getState().initialize(fs);

      // Trigger reload with a bad file
      fs.seed({
        'archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
      });
      await session.types.getState().reloadProjectLocal(fs);

      const state = session.types.getState();
      // Should still be ready (previous registry preserved if partial)
      expect(state.status).toBe('ready');
      expect(state.loadErrors.length).toBeGreaterThan(0);
    });

    it('keeps previous registry on full failure', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/nodedefs/custom.yaml': validNodeDefYaml,
      });
      await session.types.getState().initialize(fs);
      const prevCount = session.types.getState().list().length;

      // The project's folder starts failing on exists
      vi.spyOn(fs, 'exists').mockRejectedValue(new Error('disk error'));

      await session.types.getState().reloadProjectLocal(fs);

      // Previous registry should still work
      expect(session.types.getState().list().length).toBe(prevCount);
      expect(session.types.getState().loadErrors).toHaveLength(1);
      expect(session.types.getState().loadErrors[0].file).toBe('(reload)');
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

      await session.types.getState().initialize(fs);
      expect(session.types.getState().remoteInstalledCount).toBe(1);

      // Reload should preserve the remote classification
      await session.types.getState().reloadProjectLocal(fs);
      expect(session.types.getState().remoteInstalledCount).toBe(1);
      expect(session.types.getState().remoteInstalledKeys.has('community/kubernetes-deployment')).toBe(true);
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

      await session.types.getState().initialize(fs);

      const state = session.types.getState();
      expect(state.remoteInstalledVersions.get('community/kubernetes-deployment')).toBe('1.0.0');
    });
  });

  describe('effectiveUpdateCount', () => {
    it('excludes pinned entries from update count', () => {
      session.types.setState({
        availableUpdates: new Map([
          ['ns/a', '2.0.0'],
          ['ns/b', '3.0.0'],
        ]),
      });
      useRegistryStatusStore.setState({ pinnedVersions: new Map([['ns/a', '2.0.0']]) }); // ns/a is pinned to latest

      const { availableUpdates } = session.types.getState();
      const { pinnedVersions } = useRegistryStatusStore.getState();
      const effectiveUpdateCount = computeEffectiveUpdateCount(availableUpdates, pinnedVersions);

      expect(effectiveUpdateCount).toBe(1); // only ns/b is unpinned
    });

    it('re-shows badge after newer version available despite existing pin', () => {
      session.types.setState({
        availableUpdates: new Map([
          ['ns/a', '3.0.0'], // registry now has v3
        ]),
      });
      useRegistryStatusStore.setState({ pinnedVersions: new Map([['ns/a', '2.0.0']]) }); // user dismissed v2

      const { availableUpdates } = session.types.getState();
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
    session = createTestSession();
  });

  /** Defs as a base's `archcanvas/nodedefs/` loads them, through the same registry path. */
  async function inheritedFrom(yaml: Record<string, string>) {
    const base = new InMemoryFileSystem();
    base.seed(Object.fromEntries(Object.entries(yaml).map(([f, c]) => [`archcanvas/nodedefs/${f}`, c])));
    const { loadProjectLocal } = await import('@/core/registry');
    return (await loadProjectLocal(base, null)).nodeDefs;
  }

  it("a base project's local nodedef resolves in the extending project", async () => {
    await session.types.getState().initialize(new InMemoryFileSystem());
    expect(session.types.getState().resolve('custom/only-in-base')).toBeUndefined();
    session.types.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    expect(session.types.getState().resolve('custom/only-in-base')?.metadata.description).toBe('from the base');
    expect(session.types.getState().resolve('compute/service')).toBeDefined();
  });

  it("the project's own nodedef wins over the base's", async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/nodedefs/shared.yaml': own });
    await session.types.getState().initialize(fs);
    session.types.getState().setInherited(await inheritedFrom({ 'shared.yaml': def('shared', 'from the base') }));
    expect(session.types.getState().resolve('custom/shared')?.metadata.description).toBe('the project own');
  });

  it('inherited types survive initialize and clear with an empty set', async () => {
    session.types.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    await session.types.getState().initialize(new InMemoryFileSystem());
    expect(session.types.getState().resolve('custom/only-in-base')).toBeDefined();
    session.types.getState().setInherited(new Map());
    expect(session.types.getState().resolve('custom/only-in-base')).toBeUndefined();
  });

  it('inherited types never enter the lockfile', async () => {
    session.types.getState().setInherited(await inheritedFrom({ 'b.yaml': def('only-in-base', 'from the base') }));
    await session.types.getState().initialize(new InMemoryFileSystem());
    expect(Object.keys(session.types.getState().lockfile?.entries ?? {})).not.toContain('custom/only-in-base');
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
    session = createTestSession();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a late result from an earlier open is dropped: the later open's types stay", async () => {
    const a = new HeldFs('from-a');
    const b = new HeldFs('from-b');
    const slowRead = a.hold('read', 'archcanvas/nodedefs/from-a.yaml');

    const first = session.types.getState().initialize(a);
    await session.types.getState().initialize(b);
    expect(session.types.getState().resolve('custom/from-b')).toBeDefined();

    slowRead.release();
    await first;

    const state = session.types.getState();
    expect(state.resolve('custom/from-b')).toBeDefined();
    expect(state.resolve('custom/from-a')).toBeUndefined();
    expect([...state.projectLocalKeys]).toEqual(['custom/from-b']);
    expect(state.status).toBe('ready');
    expect(await a.exists(LOCK)).toBe(false);
  });

  it('the types are published before a missing lockfile is written', async () => {
    const fs = new HeldFs('own');
    const write = fs.hold('write', LOCK);

    const load = session.types.getState().initialize(fs);
    await write.reached;
    expect(session.types.getState().resolve('custom/own')).toBeDefined();
    expect(session.types.getState().status).toBe('ready');
    expect(session.types.getState().lockfile?.entries['custom/own']).toBeDefined();

    write.release();
    await load;
    expect(await fs.readFile(LOCK)).toContain('custom/own');
  });

  it('a lockfile that cannot be written leaves the types loaded', async () => {
    const fs = new HeldFs('own');
    fs.writeFailure = new Error('read-only folder');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(session.types.getState().initialize(fs)).resolves.toBeUndefined();

    expect(session.types.getState().resolve('custom/own')).toBeDefined();
    expect(session.types.getState().status).toBe('ready');
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('lockfile'), fs.writeFailure);
  });

  it('a reload of an earlier project that ends after another opens is dropped', async () => {
    const a = new HeldFs('from-a');
    await session.types.getState().initialize(a);
    const slowRead = a.hold('read', 'archcanvas/nodedefs/from-a.yaml');
    const reload = session.types.getState().reloadProjectLocal(a);

    const b = new HeldFs('from-b');
    await session.types.getState().initialize(b);
    slowRead.release();
    await reload;

    expect(session.types.getState().resolve('custom/from-b')).toBeDefined();
    expect(session.types.getState().resolve('custom/from-a')).toBeUndefined();
  });

  describe('two loads of the same project', () => {
    const TYPE = 'archcanvas/nodedefs/own.yaml';
    const described = () => session.types.getState().resolve('custom/own')?.metadata.description;
    const edit = (fs: HeldFs) => fs.seed({ [TYPE]: typeYaml('own').replace('A custom node', 'Edited on disk') });

    it("an open overtaken by a reload that fails still shows the project's own types", async () => {
      const fs = new HeldFs('own');
      fs.writeFailure = new Error('read-only folder'); // the reload writes the lockfile before it publishes
      const slowRead = fs.hold('read', TYPE);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const open = session.types.getState().initialize(fs);
      await slowRead.reached;
      await session.types.getState().reloadProjectLocal(fs);
      expect(session.types.getState().loadErrors.map((e) => e.file)).toEqual(['(reload)']);

      slowRead.release();
      await open;

      expect(described()).toBe('A custom node');
      expect(session.types.getState().status).toBe('ready');
    });

    it("of two reloads, the newer one's result stays whichever finishes last", async () => {
      const fs = new HeldFs('own');
      await session.types.getState().initialize(fs);
      const slowRead = fs.hold('read', TYPE);

      const older = session.types.getState().reloadProjectLocal(fs);
      await slowRead.reached;
      edit(fs);
      await session.types.getState().reloadProjectLocal(fs);
      slowRead.release();
      await older;

      expect(described()).toBe('Edited on disk');
    });

    it('a reload of a project other than the open one is ignored', async () => {
      const a = new HeldFs('from-a');
      const b = new HeldFs('from-b');
      await session.types.getState().initialize(b);

      await session.types.getState().reloadProjectLocal(a);

      expect(session.types.getState().resolve('custom/from-a')).toBeUndefined();
      expect(session.types.getState().resolve('custom/from-b')).toBeDefined();
    });
  });
});
