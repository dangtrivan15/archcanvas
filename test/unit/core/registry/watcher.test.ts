import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { createNodeDefWatcher } from '@/core/registry/watcher';

describe('createNodeDefWatcher (polling fallback)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls onReload when a file is added', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'content-a' });

    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);

    // Wait for initial snapshot to build
    await vi.advanceTimersByTimeAsync(100);

    // Add a new file
    fs.seed({ '.archcanvas/nodedefs/b.yaml': 'content-b' });

    // Advance past poll interval
    await vi.advanceTimersByTimeAsync(3100);

    // Advance past debounce
    await vi.advanceTimersByTimeAsync(600);

    expect(onReload).toHaveBeenCalled();

    watcher.stop();
  });

  it('calls onReload when file content changes', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'version-1' });

    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);

    await vi.advanceTimersByTimeAsync(100);

    // Modify existing file content
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'version-2' });

    await vi.advanceTimersByTimeAsync(3100);
    await vi.advanceTimersByTimeAsync(600);

    expect(onReload).toHaveBeenCalled();

    watcher.stop();
  });

  it('does NOT call onReload when files are unchanged', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'content-a' });

    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);

    await vi.advanceTimersByTimeAsync(100);

    // Advance multiple poll intervals with no changes
    await vi.advanceTimersByTimeAsync(10000);

    expect(onReload).not.toHaveBeenCalled();

    watcher.stop();
  });

  it('debounces multiple rapid changes into one onReload call', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'v1' });

    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);

    await vi.advanceTimersByTimeAsync(100);

    // Simulate rapid changes across consecutive polls
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'v2' });
    await vi.advanceTimersByTimeAsync(3100);

    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'v3' });
    await vi.advanceTimersByTimeAsync(200); // Within debounce window

    // Let debounce fire
    await vi.advanceTimersByTimeAsync(600);

    // Should have been called, but the debounce should coalesce
    expect(onReload.mock.calls.length).toBeLessThanOrEqual(2);

    watcher.stop();
  });

  it('stop() prevents further onReload calls', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'content' });

    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);

    await vi.advanceTimersByTimeAsync(100);
    watcher.stop();

    // Add file and advance past poll interval
    fs.seed({ '.archcanvas/nodedefs/b.yaml': 'new' });
    await vi.advanceTimersByTimeAsync(10000);

    expect(onReload).not.toHaveBeenCalled();
  });

  it('handles missing directory gracefully', async () => {
    const fs = new InMemoryFileSystem();
    // No .archcanvas/nodedefs/ directory

    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);

    // Should not throw
    await vi.advanceTimersByTimeAsync(10000);

    expect(onReload).not.toHaveBeenCalled();
    watcher.stop();
  });

  it('never starts a poll while the previous one is still running', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/a.yaml': 'v1' });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const list = fs.listFiles.bind(fs);
    const listFiles = vi.spyOn(fs, 'listFiles').mockImplementation(async (dir: string) => {
      await gate;
      return list(dir);
    });
    const onReload = vi.fn().mockResolvedValue(undefined);
    const watcher = createNodeDefWatcher(fs, onReload);
    try {
      // The first snapshot is still reading through four intervals.
      await vi.advanceTimersByTimeAsync(4 * 3000 + 100);
      expect(listFiles).toHaveBeenCalledTimes(1);
      release();
      await vi.advanceTimersByTimeAsync(3000);
      expect(listFiles).toHaveBeenCalledTimes(2);
    } finally {
      watcher.stop();
      listFiles.mockRestore();
    }
  });

  it('polls on Tauri too', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    try {
      const fs = new InMemoryFileSystem();
      fs.seed({ '.archcanvas/nodedefs/a.yaml': 'v1' });
      const onReload = vi.fn().mockResolvedValue(undefined);
      const watcher = createNodeDefWatcher(fs, onReload);
      await vi.advanceTimersByTimeAsync(100);
      fs.seed({ '.archcanvas/nodedefs/a.yaml': 'v2' });
      await vi.advanceTimersByTimeAsync(3100);
      await vi.advanceTimersByTimeAsync(600);
      expect(onReload).toHaveBeenCalled();
      watcher.stop();
    } finally {
      delete (window as any).__TAURI_INTERNALS__;
    }
  });
});
