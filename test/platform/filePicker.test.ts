import { describe, it, expect, vi, afterEach } from 'vitest';
import { createFilePicker } from '@/platform/filePicker';

vi.mock('@/platform/webFileSystem', () => ({
  WebFileSystem: class MockWebFileSystem {
    constructor(public handle: unknown) {}
    getName() {
      return 'proj';
    }
  },
}));

const original = Object.getOwnPropertyDescriptor(window, 'showDirectoryPicker');

afterEach(() => {
  if (original) Object.defineProperty(window, 'showDirectoryPicker', original);
  else delete (window as unknown as Record<string, unknown>).showDirectoryPicker;
});

const pickerThat = (impl: () => Promise<unknown>) => {
  (window as unknown as Record<string, unknown>).showDirectoryPicker = vi.fn(impl);
};

describe('the web folder picker', () => {
  it('returns the chosen folder', async () => {
    const handle = { name: 'proj' };
    pickerThat(() => Promise.resolve(handle));
    const source = await createFilePicker().pickDirectory();
    expect(source?.kind).toBe('local-folder');
    expect(source?.capabilities).toEqual({ write: true, watch: true });
    expect((source?.fs as unknown as { handle: unknown }).handle).toBe(handle);
  });

  it('returns null when the user cancels', async () => {
    pickerThat(() => Promise.reject(new DOMException('The user aborted a request.', 'AbortError')));
    await expect(createFilePicker().pickDirectory()).resolves.toBeNull();
  });

  it('throws any other failure, so it is not taken for a cancel', async () => {
    pickerThat(() => Promise.reject(new DOMException('Must be handling a user gesture to show a file picker.', 'SecurityError')));
    await expect(createFilePicker().pickDirectory()).rejects.toThrow('Must be handling a user gesture');
  });
});
