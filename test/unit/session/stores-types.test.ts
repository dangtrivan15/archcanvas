import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { createSession, defaultSession, type Session } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource } from '@/platform/projectSource';
import { checkForUpdates, uninstallRemoteNodeDef } from '@/shell/registryService';
import { useRegistryStore } from '@/store/registryStore';
import { createTestSession } from '../../helpers/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  for (const s of sessions.splice(0)) s.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const typeYaml = (name: string) => `
kind: NodeDef
apiVersion: v1
metadata:
  name: ${name}
  namespace: custom
  version: "1.0.0"
  displayName: ${name}
  description: A custom node
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;

/** A project with one NodeDef of its own, whose read of that file can be held. */
class HeldFs extends InMemoryFileSystem {
  private gate: { reached: () => void; wait: Promise<void> } | null = null;

  constructor(readonly typeName: string) {
    super(typeName);
    this.seed({ [`archcanvas/nodedefs/${typeName}.yaml`]: typeYaml(typeName) });
  }

  hold() {
    let release!: () => void;
    let reached!: () => void;
    const reachedP = new Promise<void>((r) => (reached = r));
    const wait = new Promise<void>((r) => (release = r));
    this.gate = { reached, wait };
    return { reached: reachedP, release };
  }

  async readFile(path: string): Promise<string> {
    const text = await super.readFile(path);
    if (this.gate && path.endsWith(`${this.typeName}.yaml`)) {
      const g = this.gate;
      this.gate = null;
      g.reached();
      await g.wait;
    }
    return text;
  }
}

describe('session types store', () => {
  it('is a session store: the hook name stays and its statics reach the default session', () => {
    const a = make();
    expect(a.types).toBe(a.types);
    expect(a.types).not.toBe(make().types);
    expect(useRegistryStore.getState()).toBe(defaultSession().types.getState());
  });

  it('two sessions resolve their own project-local types over the same built-ins', async () => {
    const a = make();
    const b = make();
    await a.types.getState().initialize(new HeldFs('from-a'));
    await b.types.getState().initialize(new HeldFs('from-b'));

    expect(a.types.getState().resolve('custom/from-a')).toBeDefined();
    expect(a.types.getState().resolve('custom/from-b')).toBeUndefined();
    expect(b.types.getState().resolve('custom/from-b')).toBeDefined();
    expect(b.types.getState().resolve('custom/from-a')).toBeUndefined();
    expect(a.types.getState().resolve('compute/service')).toBeDefined();
    expect(a.types.getState().resolve('compute/service')).toBe(b.types.getState().resolve('compute/service'));
    expect(a.types.getState().builtinKeys).toEqual(b.types.getState().builtinKeys);
  });

  it("a load overtaken by a reload in A is dropped there and leaves B alone", async () => {
    const a = make();
    const b = make();
    const fs = new HeldFs('own');
    await b.types.getState().initialize(new HeldFs('from-b'));
    const bRegistry = b.types.getState().registry;

    const slow = fs.hold();
    const first = a.types.getState().initialize(fs);
    await slow.reached;
    fs.seed({ 'archcanvas/nodedefs/newer.yaml': typeYaml('newer') });
    await a.types.getState().reloadProjectLocal(fs);
    expect(a.types.getState().resolve('custom/newer')).toBeDefined();
    const publishedRegistry = a.types.getState().registry;

    slow.release();
    await first;
    expect(a.types.getState().registry).toBe(publishedRegistry);
    expect(a.types.getState().resolve('custom/newer')).toBeDefined();
    expect(b.types.getState().registry).toBe(bRegistry);
    expect(b.types.getState().resolve('custom/from-b')).toBeDefined();
  });

  it('the load signal and projectFs are per session', async () => {
    const a = make();
    const b = make();
    const fsA = new InMemoryFileSystem('a');
    // B's open project is a view-only copy: the session says so.
    const copy = snapshotSource(new InMemoryFileSystem('b'), 'b', 'copied just now');
    const fsB = copy.fs;
    b.file.setState({ source: copy, fs: fsB });
    await a.types.getState().initialize(fsA);
    await b.types.getState().initialize(fsB);

    expect(a.types.getState().loaded).toMatchObject({ fs: fsA, writable: true });
    expect(b.types.getState().loaded).toMatchObject({ fs: fsB, writable: false });
    expect(a.types.getState().projectFs()).toBe(fsA);
    expect(b.types.getState().projectFs()).toBe(fsB);
    expect(session.types.getState().loaded).toBeNull();
  });

  it('a load that resolves after dispose publishes nothing', async () => {
    const a = make();
    const fs = new HeldFs('late');
    const slow = fs.hold();
    const load = a.types.getState().initialize(fs);
    await slow.reached;
    a.dispose();
    slow.release();
    await load.catch(() => {});
    expect(a.types.getState().registry).toBeNull();
    expect(a.types.getState().status).not.toBe('ready');
    expect(a.types.getState().loaded).toBeNull();
  });

  it('the network actions write to the session they are given, not another one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ updates: [] }) })));
    const a = make();
    const b = make();
    const fsA = new InMemoryFileSystem('a');
    await a.types.getState().initialize(fsA);
    await b.types.getState().initialize(new InMemoryFileSystem('b'));
    const versions = new Map([['acme/widget', '1.0.0']]);
    a.types.setState({ remoteInstalledVersions: versions, availableUpdates: new Map([['acme/widget', '2.0.0']]) });
    b.types.setState({ remoteInstalledVersions: versions, availableUpdates: new Map([['acme/widget', '3.0.0']]) });

    await checkForUpdates(a);
    expect(a.types.getState().updatesCheckStatus).toBe('done');
    expect(a.types.getState().availableUpdates.size).toBe(0);
    expect(b.types.getState().updatesCheckStatus).toBe('idle');
    expect(b.types.getState().availableUpdates.get('acme/widget')).toBe('3.0.0');

    await uninstallRemoteNodeDef(b, new InMemoryFileSystem('b'), 'acme', 'widget');
    expect(b.types.getState().availableUpdates.has('acme/widget')).toBe(false);
    expect(a.types.getState().lockfile).not.toBe(b.types.getState().lockfile);
    expect(session.types.getState().updatesCheckStatus).toBe('idle');
  });
});
