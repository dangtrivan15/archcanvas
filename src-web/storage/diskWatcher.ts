import type { FileSystem } from '../platform/fileSystem';
import { contentHash } from './contentHash';

export interface DiskChange {
  path: string;
  /** New file text, or null when the file is gone. */
  content: string | null;
}

export interface DiskWatcher {
  stop(): void;
  /** Polls and settles immediately; resolves after any batch has been delivered. */
  pollNow(): Promise<void>;
}

export interface DiskWatcherOptions {
  /** Path -> hash of the version the app holds (`undefined` = expected absent). Read on every tick. */
  watched: () => Map<string, string | undefined>;
  onBatch: (changes: DiskChange[]) => void | Promise<void>;
  /** Runs at the start of every poll, before the watched paths are read. */
  onTick?: () => Promise<void>;
  intervalMs?: number;
  settleMs?: number;
}

interface PathState {
  /** Last hash observed on disk (or adopted from `known`); `undefined` = absent. */
  seen: string | undefined;
  knownAtSeen: string | undefined;
}

/**
 * Polls watched paths and reports those whose disk content differs from the last
 * observed version. Changes are held until a re-poll finds nothing new, so a
 * multi-file write arrives as one batch.
 */
export function createDiskWatcher(fs: FileSystem, opts: DiskWatcherOptions): DiskWatcher {
  const intervalMs = opts.intervalMs ?? 3000;
  const settleMs = opts.settleMs ?? 500;
  const state = new Map<string, PathState>();
  const pending = new Map<string, string | null>();
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let wake: (() => void) | null = null;

  async function readDisk(path: string): Promise<string | null> {
    try {
      if (!(await fs.exists(path))) return null;
      return await fs.readFile(path);
    } catch {
      return null;
    }
  }

  /** Returns true when a new change was recorded. */
  async function tick(): Promise<boolean> {
    let found = false;
    let entries: [string, string | undefined][];
    try {
      entries = [...opts.watched()];
    } catch (err) {
      console.error('[diskWatcher] watched() failed', err);
      return false;
    }
    for (const [path, known] of entries) {
      let s = state.get(path);
      if (!s || s.knownAtSeen !== known) {
        s = { seen: known, knownAtSeen: known };
        state.set(path, s);
      }
      const content = await readDisk(path);
      if (stopped) return false;
      const hash = content === null ? undefined : contentHash(content);
      if (hash !== s.seen) {
        pending.set(path, content);
        s.seen = hash;
        found = true;
      }
    }
    return found;
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      wake = resolve;
      sleepTimer = setTimeout(resolve, ms);
    });
  }

  async function cycle(): Promise<void> {
    if (opts.onTick) {
      try {
        await opts.onTick();
      } catch (err) {
        console.error('[diskWatcher] onTick failed', err);
      }
      if (stopped) return;
    }
    if (!(await tick()) || stopped) return;
    do {
      await sleep(settleMs);
      if (stopped) return;
    } while (await tick());
    if (stopped || pending.size === 0) return;
    const batch = [...pending].map(([path, content]) => ({ path, content }));
    pending.clear();
    try {
      await opts.onBatch(batch);
    } catch (err) {
      console.error('[diskWatcher] onBatch failed', err);
      // Forget what was observed so the next tick sees these paths as changed again.
      for (const { path } of batch) state.delete(path);
    }
  }

  function run(): Promise<void> {
    if (!inFlight) {
      inFlight = cycle()
        .catch(() => {})
        .finally(() => { inFlight = null; });
    }
    return inFlight;
  }

  // A hidden tab skips its polls and catches up as soon as it is shown again.
  const hasDocument = typeof document !== 'undefined';
  const hidden = () => hasDocument && document.hidden;
  const onVisibility = () => {
    if (!stopped && !hidden()) void run();
  };
  if (hasDocument) document.addEventListener('visibilitychange', onVisibility);

  const intervalId = setInterval(() => {
    if (!hidden()) void run();
  }, intervalMs);

  return {
    stop() {
      stopped = true;
      clearInterval(intervalId);
      if (hasDocument) document.removeEventListener('visibilitychange', onVisibility);
      if (sleepTimer) clearTimeout(sleepTimer);
      wake?.();
      pending.clear();
    },
    pollNow: run,
  };
}
