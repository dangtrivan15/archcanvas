import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TYPE_LOAD_WAIT_MS } from '@/store/fileStore';
import { useOpenStore } from '@/shell/openStore';
import { NODE_FONTS, NODE_FONT_WAIT_MS } from '@/lib/nodeFonts';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { currentSession } from '@/shell/currentSession';

// Opening a project includes its own types: the project shows ('loaded') once they are loaded,
// or once TYPE_LOAD_WAIT_MS has passed, so nothing draws the project's nodes with built-ins only.

const TYPE_FILE = 'archcanvas/nodedefs/local-queue.yaml';
const QUEUE = `kind: NodeDef
apiVersion: v1
metadata:
  name: queue
  namespace: local
  version: 1.0.0
  displayName: Queue
  description: This project's own queue type.
  icon: MessageSquare
  shape: pipe
spec: {}
`;
const MAIN = `apiVersion: archcanvas/v1
project:
  name: own-types
nodes:
  - { id: q, type: local/queue }
  - { id: svc, type: compute/service }
`;

/** A project whose reads (or writes) of one file can be held until released. */
class HeldFs extends InMemoryFileSystem {
  private held = new Map<string, { gate: Promise<void>; reached: () => void }>();
  listFailure: Error | null = null;

  constructor(name: string) {
    super(name);
    this.seed({ 'archcanvas/main.yaml': MAIN, [TYPE_FILE]: QUEUE });
  }

  /** Holds the next reads (or writes) of `path`. `reached` resolves once one is waiting; `release` lets them through. */
  hold(path: string, kind: 'read' | 'write' = 'read'): { reached: Promise<void>; release: () => void } {
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const reachedP = new Promise<void>((r) => (reached = r));
    const key = `${kind}:${path}`;
    this.held.set(key, { gate, reached });
    return {
      reached: reachedP,
      release: () => {
        this.held.delete(key);
        release();
      },
    };
  }

  private async wait(kind: 'read' | 'write', path: string) {
    const h = this.held.get(`${kind}:${path}`);
    if (h) {
      h.reached();
      await h.gate;
    }
  }

  async readFile(path: string): Promise<string> {
    await this.wait('read', path);
    return super.readFile(path);
  }

  async writeFile(path: string, content: string): Promise<void> {
    await this.wait('write', path);
    return super.writeFile(path, content);
  }

  async listFiles(path: string): Promise<string[]> {
    if (this.listFailure && path === 'archcanvas/nodedefs') throw this.listFailure;
    return super.listFiles(path);
  }
}

const resolvesQueue = () => currentSession().types.getState().resolve('local/queue') !== undefined;

describe('opening a project waits for its own types', () => {
  beforeEach(async () => {
    currentSession().file.setState({ project: null, fs: null, status: 'idle', error: null, dirtyCanvases: new Set(), extendsBase: undefined });
    currentSession().types.setState({ registry: null, status: 'idle', inherited: new Map() });
    // As at app start: the built-ins, before any project.
    await currentSession().types.getState().initialize();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stays 'loading' until the types are loaded, and shows them from the first 'loaded'", async () => {
    const fs = new HeldFs('app');
    const read = fs.hold(TYPE_FILE);
    const atLoaded: boolean[] = [];
    const unsub = currentSession().file.subscribe((s, p) => {
      if (s.status === 'loaded' && p.status !== 'loaded') atLoaded.push(resolvesQueue());
    });

    const open = currentSession().file.getState().openProject(memorySource(fs));
    await read.reached;
    expect(currentSession().file.getState().status).toBe('loading');
    read.release();
    await open;
    unsub();

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(atLoaded).toEqual([true]);
  });

  it('waits for the types to be shown, not for the lockfile written after them', async () => {
    const fs = new HeldFs('app');
    const write = fs.hold('archcanvas/registry.lock.yaml', 'write');
    let opened = false;

    const open = currentSession().file.getState().openProject(memorySource(fs)).then(() => (opened = true));
    await write.reached;
    for (let i = 0; i < 20 && !opened; i++) await new Promise((r) => setImmediate(r));

    expect(opened).toBe(true);
    expect(currentSession().file.getState().status).toBe('loaded');
    expect(resolvesQueue()).toBe(true);
    write.release();
    await open;
    await vi.waitFor(async () => expect(await fs.exists('archcanvas/registry.lock.yaml')).toBe(true));
  });

  it('opens with the built-ins once the limit passes, and the types follow when they arrive', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fs = new HeldFs('app');
    const read = fs.hold(TYPE_FILE);

    const open = currentSession().file.getState().openProject(memorySource(fs));
    await read.reached;
    await vi.advanceTimersByTimeAsync(TYPE_LOAD_WAIT_MS - 1);
    expect(currentSession().file.getState().status).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    await open;
    expect(currentSession().file.getState().status).toBe('loaded');
    expect(resolvesQueue()).toBe(false);
    expect(currentSession().types.getState().resolve('compute/service')).toBeDefined();

    read.release();
    await vi.waitFor(() => expect(resolvesQueue()).toBe(true));
    expect(currentSession().types.getState().status).toBe('ready');
  });

  it('a reload of the open project (a disk change) never loads or waits for its types', async () => {
    const fs = new HeldFs('app');
    await currentSession().file.getState().openProject(memorySource(fs));
    expect(resolvesQueue()).toBe(true);
    const initialize = vi.spyOn(currentSession().types.getState(), 'initialize');
    fs.hold(TYPE_FILE); // never released: a reload that waited would never finish

    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);

    expect(initialize).not.toHaveBeenCalled();
    expect(currentSession().file.getState().status).toBe('loaded');
  });

  it('a type load that fails still opens the project, and its failure is handled', async () => {
    const fs = new HeldFs('app');
    fs.listFailure = new Error('the nodedefs folder cannot be listed');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await currentSession().file.getState().openProject(memorySource(fs));

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().types.getState().status).toBe('error');
    expect(currentSession().types.getState().resolve('compute/service')).toBeDefined();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('types'), fs.listFailure);
  });

  it('finishing onboarding loads the new project\'s types before it shows', async () => {
    const fs = new HeldFs('app');
    const read = fs.hold(TYPE_FILE);
    currentSession().file.setState({ fs, status: 'needs_onboarding' });

    const done = useOpenStore.getState().completeOnboarding('blank');
    await read.reached;
    expect(currentSession().file.getState().status).toBe('needs_onboarding');
    read.release();
    await done;

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(resolvesQueue()).toBe(true);
  });
});

describe('opening a project waits for the fonts its nodes are set in', () => {
  /** Stands in for the browser's `document.fonts`; each `load` waits until released (or fails). */
  function stubFonts() {
    let release!: () => void;
    let fail!: (err: Error) => void;
    const loaded = new Promise<void>((res, rej) => {
      release = res;
      fail = rej;
    });
    loaded.catch(() => {});
    const load = vi.fn(async () => {
      await loaded;
      return [];
    });
    Object.defineProperty(document, 'fonts', { value: { load }, configurable: true });
    return { load, release, fail };
  }

  beforeEach(async () => {
    currentSession().file.setState({ project: null, fs: null, status: 'idle', error: null, dirtyCanvases: new Set(), extendsBase: undefined });
    currentSession().types.setState({ registry: null, status: 'idle', inherited: new Map() });
    await currentSession().types.getState().initialize();
  });

  afterEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (document as any).fonts;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stays 'loading' until the node fonts have loaded", async () => {
    const fonts = stubFonts();
    const fs = new HeldFs('app');

    const open = currentSession().file.getState().openProject(memorySource(fs));
    await vi.waitFor(() => expect(resolvesQueue()).toBe(true));
    expect(currentSession().file.getState().status).toBe('loading');
    expect(fonts.load.mock.calls.map((c) => (c as unknown[])[0])).toEqual(NODE_FONTS);

    fonts.release();
    await open;
    expect(currentSession().file.getState().status).toBe('loaded');
  });

  it('opens once the limit passes when the fonts never arrive', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fonts = stubFonts();
    const open = currentSession().file.getState().openProject(memorySource(new HeldFs('app')));
    // The limit starts when the fonts are asked for (setImmediate is not faked here).
    while (fonts.load.mock.calls.length === 0) await new Promise((r) => setImmediate(r));

    await vi.advanceTimersByTimeAsync(NODE_FONT_WAIT_MS - 1);
    expect(currentSession().file.getState().status).toBe('loading');
    await vi.advanceTimersByTimeAsync(1);
    await open;
    expect(currentSession().file.getState().status).toBe('loaded');
  });

  it('a font that fails to load still opens the project', async () => {
    const fonts = stubFonts();
    fonts.fail(new Error('font download failed'));

    await currentSession().file.getState().openProject(memorySource(new HeldFs('app')));

    expect(currentSession().file.getState().status).toBe('loaded');
  });

  it('a reload of the open project never waits for fonts', async () => {
    const fonts = stubFonts();
    fonts.release();
    const fs = new HeldFs('app');
    await currentSession().file.getState().openProject(memorySource(fs));
    fonts.load.mockClear();

    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);

    expect(fonts.load).not.toHaveBeenCalled();
  });
});
