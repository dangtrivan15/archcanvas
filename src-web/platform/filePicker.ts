import type { FileSystem } from './fileSystem';

/**
 * Abstraction for directory picker dialogs.
 * Returns a FileSystem bound to the chosen directory, or null if the user cancelled.
 */
export interface FilePicker {
  pickDirectory(): Promise<FileSystem | null>;
}

/**
 * Web implementation — uses the File System Access API's showDirectoryPicker().
 */
class WebFilePicker implements FilePicker {
  async pickDirectory(): Promise<FileSystem | null> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const handle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
      const { WebFileSystem } = await import('./webFileSystem');
      return new WebFileSystem(handle);
    } catch {
      // User cancelled (AbortError) or API not supported
      return null;
    }
  }
}

/**
 * True when the File System Access API (showDirectoryPicker) is available.
 * Chromium-only; absent in Safari, Firefox, and mobile browsers.
 */
export function isDirectoryPickerSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

/**
 * Return the FilePicker implementation.
 * Accepts an override for testability (dependency injection).
 */
export function createFilePicker(override?: FilePicker): FilePicker {
  if (override) return override;

  return new WebFilePicker();
}
