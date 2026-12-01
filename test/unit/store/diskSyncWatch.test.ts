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
const { useFileStore } = await import('@/store/fileStore');
const { useDiskSyncStore } = await import('@/store/diskSyncStore');

describe('watchProjectFiles', () => {
  const fsA = { getName: () => 'a' } as unknown as FileSystem;
  const fsB = { getName: () => 'b' } as unknown as FileSystem;
  let unwatch: () => void;

  beforeEach(() => {
    created.length = 0;
    useFileStore.setState({ status: 'idle', fs: null, project: null });
    unwatch = watchProjectFiles();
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
    const batch: DiskChange[] = [{ path: '.archcanvas/main.yaml', content: 'x' }];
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
});
