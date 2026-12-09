import type { FileSystem } from '../../platform/fileSystem';
import { ensurePin, type EnsureDeps } from './ensurePin';
import { copyDir, parsePin } from './pin';

export type PinOpener = (p: { name: string; entry: unknown; from: FileSystem }) => Promise<FileSystem>;

/**
 * Opens a pinned project from its copy inside `rootFs`. Every copy lands in `rootFs`, so the
 * opener ignores `from`. One copy yields one filesystem, and concurrent opens share one download.
 */
export function createPinOpener(rootFs: FileSystem, deps: EnsureDeps): PinOpener {
  const opened = new Map<string, Promise<FileSystem>>();
  return async ({ name, entry }) => {
    const pin = parsePin(name, entry);
    const key = copyDir(pin);
    let existing = opened.get(key);
    if (!existing) {
      existing = ensurePin(rootFs, pin, deps);
      opened.set(key, existing);
      // A failed open is not kept, so the next open tries again.
      existing.catch(() => {
        if (opened.get(key) === existing) opened.delete(key);
      });
    }
    return existing;
  };
}
