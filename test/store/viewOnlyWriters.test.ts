import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useFileStore } from '@/store/fileStore';
import { useOpenStore, setLocalStorage } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource, NO_PROJECT_TEXT, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { watchProjectFiles, watchProjectTypes } from '@/store/diskSyncWatch';
import { defaultSession } from '@/session';
import type { FileSystem } from '@/platform/fileSystem';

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

const MAIN = 'apiVersion: archcanvas/v1\nproject:\n  name: P\nnodes:\n  - id: a\n    type: compute/service\n';

function mockStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

function reset() {
  useFileStore.setState({
    project: null, dirtyCanvases: new Set(), status: 'idle', error: null,
    fs: null, source: null, projectPath: null,
  });
  useOpenStore.setState({ recentProjects: [] });
}

function spy(fs: FileSystem) {
  const writes = [vi.spyOn(fs, 'writeFile'), vi.spyOn(fs, 'mkdir'), vi.spyOn(fs, 'deleteFile')];
  return () => writes.reduce((n, s) => n + s.mock.calls.length, 0);
}

async function snapshot(files: Record<string, string>) {
  const mem = new InMemoryFileSystem('copy');
  for (const [p, c] of Object.entries(files)) await mem.writeFile(p, c);
  const source = snapshotSource(mem, 'copy', 'A copy');
  return { source, writeCount: spy(source.fs) };
}

describe('a view-only folder without a project', () => {
  beforeEach(() => { setLocalStorage(mockStorage()); reset(); });

  const cases: Record<string, Record<string, string>> = {
    'no archcanvas': { 'readme.md': 'x' },
    'no main.yaml': { 'archcanvas/other.yaml': 'x: 1\n' },
    'an empty main.yaml': { 'archcanvas/main.yaml': '  \n' },
    'a main.yaml with no entries': { 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: P\nnodes: []\nedges: []\nentities: []\n' },
  };
  for (const [name, files] of Object.entries(cases)) {
    it(`ends in an error for ${name}, never onboarding`, async () => {
      const { source, writeCount } = await snapshot(files);
      await useFileStore.getState().openProject(source);
      const s = useFileStore.getState();
      expect(s.status).toBe('error');
      expect(s.error).toBe(NO_PROJECT_TEXT);
      expect(writeCount()).toBe(0);
    });
  }

  it('a writable folder without a project still onboards', async () => {
    await useFileStore.getState().openProject(memorySource(new InMemoryFileSystem('empty')));
    expect(useFileStore.getState().status).toBe('needs_onboarding');
  });
});

describe('writers on a view-only source', () => {
  beforeEach(() => { setLocalStorage(mockStorage()); reset(); });

  it('completeOnboarding refuses and writes nothing', async () => {
    const { source, writeCount } = await snapshot({});
    useFileStore.setState({ source, fs: source.fs, status: 'needs_onboarding' });
    await useOpenStore.getState().completeOnboarding('blank');
    expect(writeCount()).toBe(0);
    expect(useFileStore.getState().status).toBe('needs_onboarding');
  });

  it('save is silent: resolves, no writes, no error', async () => {
    const { source, writeCount } = await snapshot({ 'archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(source);
    expect(useFileStore.getState().status).toBe('loaded');
    useFileStore.getState().markDirty('__root__');
    await expect(useFileStore.getState().save()).resolves.toBeUndefined();
    expect(writeCount()).toBe(0);
    expect(useFileStore.getState().error).toBeNull();
  });

  it('saveAll is silent too', async () => {
    const { source, writeCount } = await snapshot({ 'archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(source);
    useFileStore.getState().markDirty('__root__');
    await useFileStore.getState().saveAll(source.fs);
    expect(writeCount()).toBe(0);
    expect(useFileStore.getState().error).toBeNull();
    expect(VIEW_ONLY_TEXT).toBeTruthy();
  });
});

describe('watchers follow the source', () => {
  let stops: Array<() => void> = [];
  beforeEach(() => {
    vi.useFakeTimers();
    setLocalStorage(mockStorage());
    reset();
    stops = [watchProjectFiles(defaultSession()), watchProjectTypes(defaultSession())];
  });
  afterEach(() => {
    stops.forEach((s) => s());
    vi.useRealTimers();
  });

  it('starts no watcher for an unwatched source', async () => {
    const { source } = await snapshot({ 'archcanvas/main.yaml': MAIN, 'archcanvas/nodedefs/x.yaml': NODEDEF });
    const reads = (['readFile', 'stat', 'listFiles', 'exists'] as const).map((m) => vi.spyOn(source.fs, m));
    const timers = vi.getTimerCount();
    await useFileStore.getState().openProject(source);
    expect(useFileStore.getState().status).toBe('loaded');
    const before = reads.map((r) => r.mock.calls.length);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads.map((r) => r.mock.calls.length)).toEqual(before);
    expect(vi.getTimerCount()).toBe(timers);
  });

  it('opening a writable project after a copy restarts both watchers, once each', async () => {
    const { source } = await snapshot({ 'archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(source);
    await vi.advanceTimersByTimeAsync(5_000);
    const idle = vi.getTimerCount();

    const live = async (name: string) => {
      const mem = new InMemoryFileSystem(name);
      await mem.writeFile('archcanvas/main.yaml', MAIN);
      await mem.writeFile('archcanvas/nodedefs/x.yaml', NODEDEF);
      const diskPolls = vi.spyOn(mem, 'exists');
      const typePolls = vi.spyOn(mem, 'listFiles');
      return {
        mem,
        // The disk watcher checks main.yaml; the type watcher lists nodedefs/.
        disk: () => diskPolls.mock.calls.filter(([p]) => p === 'archcanvas/main.yaml').length,
        types: () => typePolls.mock.calls.filter(([p]) => p === 'archcanvas/nodedefs').length,
      };
    };

    const a = await live('live');
    await useFileStore.getState().openProject(memorySource(a.mem));
    expect(useFileStore.getState().status).toBe('loaded');
    const [disk0, types0] = [a.disk(), a.types()];
    await vi.advanceTimersByTimeAsync(4_000);
    expect(a.disk()).toBeGreaterThan(disk0);
    expect(a.types()).toBeGreaterThan(types0);
    expect(vi.getTimerCount()).toBeGreaterThan(idle);

    // A second writable open replaces the watchers: the first stops, the second runs, one of each.
    const running = vi.getTimerCount();
    const b = await live('live2');
    await useFileStore.getState().openProject(memorySource(b.mem));
    const [aDisk, aTypes, bDisk0, bTypes0] = [a.disk(), a.types(), b.disk(), b.types()];
    await vi.advanceTimersByTimeAsync(4_000);
    expect(a.disk()).toBe(aDisk);
    expect(a.types()).toBe(aTypes);
    expect(b.disk()).toBeGreaterThan(bDisk0);
    expect(b.types()).toBeGreaterThan(bTypes0);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(running);

    // Back to a copy: both stop, nothing is left running.
    const { source: copy } = await snapshot({ 'archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(copy);
    await vi.advanceTimersByTimeAsync(1_000);
    const [bDisk, bTypes] = [b.disk(), b.types()];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.disk()).toBe(bDisk);
    expect(b.types()).toBe(bTypes);
    expect(vi.getTimerCount()).toBe(idle);
  });
});
