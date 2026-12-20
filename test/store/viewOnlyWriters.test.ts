import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useFileStore, setLocalStorage } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, snapshotSource, NO_PROJECT_TEXT, VIEW_ONLY_TEXT } from '@/platform/projectSource';
import { watchProjectFiles, watchProjectTypes } from '@/store/diskSyncWatch';
import type { FileSystem } from '@/platform/fileSystem';

const MAIN = 'project:\n  name: P\nnodes:\n  - id: a\n    type: compute/service\n';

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
    fs: null, source: null, recentProjects: [], projectPath: null,
  });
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
    'no .archcanvas': { 'readme.md': 'x' },
    'no main.yaml': { '.archcanvas/other.yaml': 'x: 1\n' },
    'an empty main.yaml': { '.archcanvas/main.yaml': '  \n' },
    'a main.yaml with no entries': { '.archcanvas/main.yaml': 'project:\n  name: P\nnodes: []\nedges: []\nentities: []\n' },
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
    await useFileStore.getState().completeOnboarding('blank');
    expect(writeCount()).toBe(0);
    expect(useFileStore.getState().status).toBe('needs_onboarding');
  });

  it('save is silent: resolves, no writes, no error', async () => {
    const { source, writeCount } = await snapshot({ '.archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(source);
    expect(useFileStore.getState().status).toBe('loaded');
    useFileStore.getState().markDirty('__root__');
    await expect(useFileStore.getState().save()).resolves.toBeUndefined();
    expect(writeCount()).toBe(0);
    expect(useFileStore.getState().error).toBeNull();
  });

  it('saveAll is silent too', async () => {
    const { source, writeCount } = await snapshot({ '.archcanvas/main.yaml': MAIN });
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
    stops = [watchProjectFiles(), watchProjectTypes()];
  });
  afterEach(() => {
    stops.forEach((s) => s());
    vi.useRealTimers();
  });

  it('starts no watcher for an unwatched source', async () => {
    const { source } = await snapshot({ '.archcanvas/main.yaml': MAIN });
    const reads = [vi.spyOn(source.fs, 'readFile'), vi.spyOn(source.fs, 'stat'), vi.spyOn(source.fs, 'listFiles')];
    await useFileStore.getState().openProject(source);
    expect(useFileStore.getState().status).toBe('loaded');
    const before = reads.map((r) => r.mock.calls.length);
    const timers = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads.map((r) => r.mock.calls.length)).toEqual(before);
    expect(vi.getTimerCount()).toBe(timers);
  });

  it('opening a writable project after a copy restarts both watchers, once each', async () => {
    const { source } = await snapshot({ '.archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(source);
    await vi.advanceTimersByTimeAsync(5_000);
    const idle = vi.getTimerCount();

    const mem = new InMemoryFileSystem('live');
    await mem.writeFile('.archcanvas/main.yaml', MAIN);
    const stat = vi.spyOn(mem, 'stat');
    const exists = vi.spyOn(mem, 'exists');
    await useFileStore.getState().openProject(memorySource(mem));
    expect(useFileStore.getState().status).toBe('loaded');

    const calls0 = stat.mock.calls.length + exists.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(stat.mock.calls.length + exists.mock.calls.length).toBeGreaterThan(calls0);
    expect(vi.getTimerCount()).toBeGreaterThan(idle);

    // A second writable open replaces the watchers: the timer count doesn't grow.
    const running = vi.getTimerCount();
    const other = new InMemoryFileSystem('live2');
    await other.writeFile('.archcanvas/main.yaml', MAIN);
    await useFileStore.getState().openProject(memorySource(other));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(running);

    // Back to a copy: both stop, nothing is left running.
    const { source: copy } = await snapshot({ '.archcanvas/main.yaml': MAIN });
    await useFileStore.getState().openProject(copy);
    await vi.advanceTimersByTimeAsync(1_000);
    const afterCopy = stat.mock.calls.length + exists.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stat.mock.calls.length + exists.mock.calls.length).toBe(afterCopy);
    expect(vi.getTimerCount()).toBe(idle);
  });
});
