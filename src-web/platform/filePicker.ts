import type { ProjectSource } from './projectSource';
import { localFolderSource } from './projectSource';

/**
 * Abstraction for directory picker dialogs.
 * Returns a ProjectSource bound to the chosen directory, or null if the user cancelled;
 * any other failure is thrown.
 */
export interface FilePicker {
  pickDirectory(): Promise<ProjectSource | null>;
}

/**
 * Web implementation — uses the File System Access API's showDirectoryPicker().
 */
class WebFilePicker implements FilePicker {
  async pickDirectory(): Promise<ProjectSource | null> {
    let handle: FileSystemDirectoryHandle;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      handle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
    } catch (err) {
      // Only a cancel is a cancel. A refusal (no click in this tab) or a failure is the caller's to report.
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      throw err;
    }
    // Loaded on demand: after a release a page opened earlier can't load it (see appUpdate.ts).
    const { WebFileSystem } = await import('./webFileSystem');
    return localFolderSource(new WebFileSystem(handle));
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
