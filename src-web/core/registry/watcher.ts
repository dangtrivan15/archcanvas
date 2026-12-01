import type { FileSystem } from '@/platform/fileSystem';

const NODEDEFS_DIR = '.archcanvas/nodedefs';
const POLL_INTERVAL = 3000;
const DEBOUNCE_MS = 500;

export interface NodeDefWatcher {
  /** Stop watching and clean up resources. */
  stop(): void;
}

function debounce(fn: () => void, ms: number): { trigger: () => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    trigger: () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fn, ms);
    },
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/**
 * Simple hash of a string for content comparison (not cryptographic).
 * djb2 algorithm -- fast and sufficient for change detection.
 */
function simpleHash(str: string): number {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) | 0;
  }
  return hash;
}

/**
 * Watch .archcanvas/nodedefs/ for changes and trigger registry reload.
 * Content-aware polling on every platform: the native Tauri watcher needs a
 * plugin feature the desktop build doesn't enable.
 */
export function createNodeDefWatcher(
  fs: FileSystem,
  onReload: () => Promise<void>,
): NodeDefWatcher {
  // `dir` is relative to the FileSystem root — used for all fs.* calls below,
  // which the platform layer resolves against the project directory.
  const dir = NODEDEFS_DIR;
  const debouncedReload = debounce(() => { onReload(); }, DEBOUNCE_MS);

  // Read file contents and compare hashes
  let prevSnapshot = new Map<string, number>(); // filename -> content hash

  async function buildSnapshot(): Promise<Map<string, number>> {
    const snapshot = new Map<string, number>();
    try {
      const exists = await fs.exists(dir);
      if (!exists) return snapshot;

      const files = await fs.listFiles(dir);
      const yamlFiles = files.filter(f => f.endsWith('.yaml') || f.endsWith('.yml'));

      for (const file of yamlFiles) {
        try {
          const content = await fs.readFile(`${dir}/${file}`);
          snapshot.set(file, simpleHash(content));
        } catch {
          // File may have been deleted between list and read
          snapshot.set(file, -1);
        }
      }
    } catch {
      // Directory doesn't exist or is inaccessible
    }
    return snapshot;
  }

  function snapshotsEqual(a: Map<string, number>, b: Map<string, number>): boolean {
    if (a.size !== b.size) return false;
    for (const [key, val] of a) {
      if (b.get(key) !== val) return false;
    }
    return true;
  }

  // A slow read must not overlap the next tick's: one poll at a time, the first snapshot included.
  let polling = true;
  buildSnapshot()
    .then(snap => { prevSnapshot = snap; })
    .finally(() => { polling = false; });

  const intervalId = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const currentSnapshot = await buildSnapshot();
      if (!snapshotsEqual(prevSnapshot, currentSnapshot)) {
        prevSnapshot = currentSnapshot;
        debouncedReload.trigger();
      }
    } finally {
      polling = false;
    }
  }, POLL_INTERVAL);

  return {
    stop() {
      clearInterval(intervalId);
      debouncedReload.cancel();
    },
  };
}
