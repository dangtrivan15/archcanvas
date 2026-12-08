import { describe, it, expect, vi, afterEach } from 'vitest';

// We test createFileSystem's environment detection branches.
// Since tests run in jsdom (window is defined), we manipulate the window
// global to test each branch.

/** Asserts an object has all 5 FileSystem methods */
function expectFileSystemShape(fs: { [key: string]: unknown }) {
  expect(typeof fs.readFile).toBe('function');
  expect(typeof fs.writeFile).toBe('function');
  expect(typeof fs.listFiles).toBe('function');
  expect(typeof fs.exists).toBe('function');
  expect(typeof fs.mkdir).toBe('function');
}

describe('createFileSystem', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    // Restore window to its original state
    if (originalWindow !== undefined) {
      globalThis.window = originalWindow;
    } else {
      // @ts-expect-error — removing window to simulate Node.js environment
      delete globalThis.window;
    }
    vi.restoreAllMocks();
    vi.resetModules();
  });

  describe('Branch 1: WebFileSystem (FileSystemDirectoryHandle)', () => {
    it('returns WebFileSystem when given a FileSystemDirectoryHandle-like object', async () => {
      const { createFileSystem } = await import('@/platform/createFileSystem');
      const mockHandle = {
        getFileHandle: vi.fn(),
        getDirectoryHandle: vi.fn(),
        kind: 'directory' as const,
        name: 'root',
      } as unknown as FileSystemDirectoryHandle;

      const fs = await createFileSystem(mockHandle);
      expectFileSystemShape(fs as unknown as { [key: string]: unknown });
    });
  });

  describe('Branch 2: NodeFileSystem (no window)', () => {
    it('returns NodeFileSystem when window is undefined', async () => {
      // Remove window to simulate Node.js environment
      // @ts-expect-error — removing window to simulate Node.js
      delete globalThis.window;

      const { createFileSystem } = await import('@/platform/createFileSystem');
      const fs = await createFileSystem('/tmp/test-root');
      expectFileSystemShape(fs as unknown as { [key: string]: unknown });
    });
  });

  describe('Branch 3: Unknown environment (error)', () => {
    it('throws when window exists and the root is a string path', async () => {
      // In jsdom, window is defined, so a string path has no filesystem to bind to.
      const { createFileSystem } = await import('@/platform/createFileSystem');
      await expect(createFileSystem('/some/path')).rejects.toThrow(
        /unable to detect platform/i,
      );
    });
  });

  describe('input validation', () => {
    it('throws on non-string non-handle argument', async () => {
      const { createFileSystem } = await import('@/platform/createFileSystem');
      // @ts-expect-error — testing invalid input
      await expect(createFileSystem(42)).rejects.toThrow(
        /expected a string path or FileSystemDirectoryHandle/i,
      );
    });

    it('throws on null argument', async () => {
      const { createFileSystem } = await import('@/platform/createFileSystem');
      // @ts-expect-error — testing null input
      await expect(createFileSystem(null)).rejects.toThrow();
    });
  });
});
