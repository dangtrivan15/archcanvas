import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import * as registryService from '@/shell/registryService';
import { startRegistryService } from '@/shell/registryService';
import { currentSession } from '@/shell/currentSession';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

// A types load starts the registry service's follow-up work, which follows the website's session. The types
// store on a session of the test's own is in registryStore.test.ts.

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

describe('registryStore — type loads', () => {
  const typeYaml = (name: string) => validNodeDefYaml.replace('name: custom-node', `name: ${name}`);

  /** A project with one NodeDef of its own, whose reads of a path can be held. */
  class HeldFs extends InMemoryFileSystem {
    private holds = new Map<string, { gate: Promise<void>; reached: () => void }>();

    constructor(typeName: string) {
      super(typeName);
      this.seed({ [`archcanvas/nodedefs/${typeName}.yaml`]: typeYaml(typeName) });
    }

    /**
     * Holds the next read of `path`; `reached` resolves once it waits, `release` lets it through. A held
     * read returns the file as it was when the read started.
     */
    hold(kind: 'read', path: string) {
      let release!: () => void;
      let reached!: () => void;
      const reachedP = new Promise<void>((r) => (reached = r));
      const gate = new Promise<void>((r) => (release = r));
      this.holds.set(`${kind}:${path}`, { gate, reached });
      return { reached: reachedP, release };
    }

    private async wait(kind: 'read', path: string) {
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
  }

  beforeEach(() => {
    currentSession().types.setState({ registry: null, status: 'idle', inherited: new Map(), lockfile: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
  });
});
