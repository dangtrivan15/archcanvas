import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FileSystem } from '@/platform/fileSystem';
import type { DiskChange, DiskWatcherOptions } from '@/storage/diskWatcher';

const created: { fs: FileSystem; opts: DiskWatcherOptions; stop: ReturnType<typeof vi.fn> }[] = [];
vi.mock('@/storage/diskWatcher', () => ({
  createDiskWatcher: (fs: FileSystem, opts: DiskWatcherOptions) => {
    const stop = vi.fn();
    created.push({ fs, opts, stop });
    return { stop, pollNow: async () => {} };
  },
}));

const { watchProjectFiles } = await import('@/store/diskSyncWatch');
const { defaultSession } = await import('@/session');
const { useFileStore } = await import('@/store/fileStore');
const { useDiskSyncStore } = await import('@/store/diskSyncStore');
const { InMemoryFileSystem } = await import('@/platform/inMemoryFileSystem');
const { isSessionFile, resetSessionFiles } = await import('@/storage/sessionFiles');

describe('watchProjectFiles', () => {
  const fsA = { getName: () => 'a' } as unknown as FileSystem;
  const fsB = { getName: () => 'b' } as unknown as FileSystem;
  let unwatch: () => void;

  beforeEach(() => {
    created.length = 0;
    useFileStore.setState({ status: 'idle', fs: null, project: null });
    unwatch = watchProjectFiles(defaultSession());
  });

  afterEach(() => {
    unwatch();
    vi.restoreAllMocks();
  });

  it('starts a watcher on the project filesystem when the project loads', () => {
    useFileStore.setState({ status: 'loaded', fs: fsA });
    expect(created).toHaveLength(1);
    expect(created[0].fs).toBe(fsA);
  });

  it("hands each batch to the store with the watcher's filesystem", async () => {
    const apply = vi.spyOn(useDiskSyncStore.getState(), 'applyBatch').mockResolvedValue();
    useFileStore.setState({ status: 'loaded', fs: fsA });
    const batch: DiskChange[] = [{ path: 'archcanvas/main.yaml', content: 'x' }];
    await created[0].opts.onBatch(batch);
    expect(apply).toHaveBeenCalledWith(batch, fsA);
  });

  it("stops the watcher when the status leaves 'loaded', and starts a new one on the next load", () => {
    useFileStore.setState({ status: 'loaded', fs: fsA });
    useFileStore.setState({ status: 'needs_onboarding', fs: fsB });
    expect(created[0].stop).toHaveBeenCalled();
    useFileStore.setState({ status: 'loaded', fs: fsB });
    expect(created).toHaveLength(2);
    expect(created[1].fs).toBe(fsB);
    expect(created[1].stop).not.toHaveBeenCalled();
  });

  it('the returned function stops the watcher', () => {
    useFileStore.setState({ status: 'loaded', fs: fsA });
    unwatch();
    expect(created[0].stop).toHaveBeenCalled();
  });

  it('each poll notes the files under archcanvas, so a file added after open is a taken name', async () => {
    resetSessionFiles();
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/main.yaml': 'x', 'archcanvas/late.yaml': 'y' });
    useFileStore.setState({ status: 'loaded', fs });
    await created[0].opts.onTick!();
    expect(isSessionFile('late.yaml')).toBe(true);
  });

  it('a poll whose listing ends after the project was closed notes nothing', async () => {
    resetSessionFiles();
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/main.yaml': 'x', 'archcanvas/late.yaml': 'y' });
    useFileStore.setState({ status: 'loaded', fs });
    const polled = created[0].opts.onTick!();
    useFileStore.setState({ status: 'loading' });
    await polled;
    expect(isSessionFile('late.yaml')).toBe(false);
  });
});
