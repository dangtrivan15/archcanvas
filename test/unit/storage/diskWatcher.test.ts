import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { contentHash as h } from '@/storage/contentHash';
import { createDiskWatcher, type DiskChange, type DiskWatcher } from '@/storage/diskWatcher';

const M = '.archcanvas/main.yaml';
const S = '.archcanvas/svc-api.yaml';
const CYCLE = 3000 + 500 + 50;

describe('createDiskWatcher', () => {
  let fs: InMemoryFileSystem;
  let known: Map<string, string | undefined>;
  let onBatch: Mock<(changes: DiskChange[]) => void>;
  let w: DiskWatcher;

  function start(target: FileSystem = fs): DiskWatcher {
    w = createDiskWatcher(target, { watched: () => known, onBatch });
    return w;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    fs = new InMemoryFileSystem();
    fs.seed({ [M]: 'a' });
    known = new Map([[M, h('a')]]);
    onBatch = vi.fn<(changes: DiskChange[]) => void>();
  });

  afterEach(() => {
    w?.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('while the document is hidden', () => {
    let hidden: boolean;
    beforeEach(() => {
      hidden = true;
      vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    });
    const show = () => {
      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('does not poll', async () => {
      const exists = vi.spyOn(fs, 'exists');
      start();
      fs.seed({ [M]: 'b' });
      await vi.advanceTimersByTimeAsync(3 * CYCLE);
      expect(exists).not.toHaveBeenCalled();
      expect(onBatch).not.toHaveBeenCalled();
    });

    it('polls as soon as it is visible again, without waiting for the interval', async () => {
      start();
      fs.seed({ [M]: 'b' });
      await vi.advanceTimersByTimeAsync(CYCLE);
      expect(onBatch).not.toHaveBeenCalled();
      show();
      await vi.advanceTimersByTimeAsync(500 + 50);
      expect(onBatch).toHaveBeenCalledWith([{ path: M, content: 'b' }]);
    });

    it('stop() removes the visibility listener', () => {
      const add = vi.spyOn(document, 'addEventListener');
      const remove = vi.spyOn(document, 'removeEventListener');
      start();
      const added = add.mock.calls.find(([type]) => type === 'visibilitychange');
      expect(added).toBeDefined();
      w.stop();
      expect(remove).toHaveBeenCalledWith('visibilitychange', added![1]);
    });
  });

  it('reports a changed file once, after settling', async () => {
    start();
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    await vi.advanceTimersByTimeAsync(3 * 3000);
    expect(onBatch).toHaveBeenCalledTimes(1);
    expect(onBatch).toHaveBeenCalledWith([{ path: M, content: 'b' }]);
  });

  it("ignores the app's own write", async () => {
    start();
    fs.seed({ [M]: 'b' });
    known.set(M, h('b'));
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).not.toHaveBeenCalled();
  });

  it('ignores a rewrite with identical content', async () => {
    start();
    fs.seed({ [M]: 'a' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).not.toHaveBeenCalled();
  });

  it('reports a deletion as content null', async () => {
    start();
    await fs.deleteFile(M);
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).toHaveBeenCalledWith([{ path: M, content: null }]);
  });

  it('reports a file appearing at an expected-absent path', async () => {
    known.set(S, undefined);
    start();
    fs.seed({ [S]: 'new' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).toHaveBeenCalledWith([{ path: S, content: 'new' }]);
  });

  it('collects a two-step write into one batch', async () => {
    known.set(S, undefined);
    start();
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(3000);
    fs.seed({ [S]: 'new' });
    await vi.advanceTimersByTimeAsync(500 + 500 + 50);
    expect(onBatch).toHaveBeenCalledTimes(1);
    const paths = onBatch.mock.calls[0][0].map((c) => c.path).sort();
    expect(paths).toEqual([M, S].sort());
  });

  it('reports a second, different change to the same path', async () => {
    start();
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    fs.seed({ [M]: 'c' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).toHaveBeenCalledTimes(2);
    expect(onBatch).toHaveBeenLastCalledWith([{ path: M, content: 'c' }]);
  });

  it('reports a revert to the known version', async () => {
    start();
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    fs.seed({ [M]: 'a' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).toHaveBeenCalledTimes(2);
    expect(onBatch).toHaveBeenLastCalledWith([{ path: M, content: 'a' }]);
  });

  it('stop() during settling delivers nothing', async () => {
    start();
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(3000 + 100);
    w.stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(onBatch).not.toHaveBeenCalled();
  });

  it('pollNow() delivers without waiting for the interval', async () => {
    start();
    fs.seed({ [M]: 'b' });
    const p = w.pollNow();
    await vi.advanceTimersByTimeAsync(600);
    await p;
    expect(onBatch).toHaveBeenCalledTimes(1);
  });

  it('treats a stub filesystem that reads "" but reports exists=false as absent', async () => {
    const stub = {
      exists: async () => false,
      readFile: async () => '',
    } as unknown as FileSystem;
    known = new Map([[S, undefined]]);
    start(stub);
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).not.toHaveBeenCalled();
  });

  it('logs a failing onBatch and delivers the same change on a later cycle', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    onBatch.mockRejectedValueOnce(new Error('boom'));
    start();
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0][0]).toContain('[diskWatcher]');
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).toHaveBeenCalledTimes(2);
    expect(onBatch).toHaveBeenLastCalledWith([{ path: M, content: 'b' }]);
    errSpy.mockRestore();
  });

  it('logs a throwing watched() and keeps polling', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    w = createDiskWatcher(fs, {
      watched: () => {
        if (calls++ === 0) throw new Error('nope');
        return known;
      },
      onBatch,
    });
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0][0]).toContain('[diskWatcher]');
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onBatch).toHaveBeenCalledWith([{ path: M, content: 'b' }]);
    errSpy.mockRestore();
  });

  it('runs onTick at the start of every poll; a failing onTick is logged and the poll goes on', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onTick = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('boom')).mockResolvedValue();
    w = createDiskWatcher(fs, { watched: () => known, onBatch, onTick });
    fs.seed({ [M]: 'b' });
    await vi.advanceTimersByTimeAsync(CYCLE);
    expect(onTick).toHaveBeenCalledTimes(1);
    expect(errSpy.mock.calls[0][0]).toContain('[diskWatcher]');
    expect(onBatch).toHaveBeenCalledWith([{ path: M, content: 'b' }]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(onTick).toHaveBeenCalledTimes(2);
    errSpy.mockRestore();
  });
});
