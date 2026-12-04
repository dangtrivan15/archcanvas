import type { FileSystem } from '../platform/fileSystem';
import { createDiskWatcher, type DiskWatcher } from '../storage/diskWatcher';
import { contentHash } from '../storage/contentHash';
import { useBaseStore } from './baseStore';

const RELOAD_DEBOUNCE_MS = 300;
const CANVAS_DIR = '.archcanvas';

/** Every canvas file under one base project's `.archcanvas`, with the hash of what is on disk now. */
async function snapshotOf(fs: FileSystem): Promise<Map<string, string | undefined>> {
  const out = new Map<string, string | undefined>();
  let names: string[] = [];
  try {
    names = (await fs.listFiles(CANVAS_DIR)).filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'));
  } catch {
    // An unreadable listing watches nothing.
  }
  for (const name of names) {
    const path = `${CANVAS_DIR}/${name}`;
    try {
      out.set(path, contentHash(await fs.readFile(path)));
    } catch {
      // A file that can't be read is picked up when it changes.
    }
  }
  return out;
}

/**
 * Watches the base projects' files while the base is ready, and reloads the base when
 * one changes (debounced, so a multi-file write reloads once). One watcher per base
 * filesystem. A reload restarts the watchers on the new file list. These changes never
 * go through `diskSyncStore`: nothing in a base is this project's to resolve.
 * Returns a function that stops watching.
 */
export function watchBaseFiles(): () => void {
  let watchers: DiskWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let token = 0;

  const stopWatchers = () => {
    token++;
    for (const w of watchers) w.stop();
    watchers = [];
  };
  const stop = () => {
    stopWatchers();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const scheduleReload = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void useBaseStore.getState().reload();
    }, RELOAD_DEBOUNCE_MS);
  };

  async function start(chain: { fs: FileSystem }[]) {
    const mine = ++token;
    const fresh: DiskWatcher[] = [];
    for (const { fs } of chain) {
      const files = await snapshotOf(fs);
      if (mine !== token) {
        for (const w of fresh) w.stop();
        return;
      }
      fresh.push(createDiskWatcher(fs, { watched: () => files, onBatch: scheduleReload }));
    }
    watchers = fresh;
  }

  const unsubscribe = useBaseStore.subscribe((state, prev) => {
    if (state.status !== 'ready') {
      if (prev.status === 'ready') stop();
      return;
    }
    if (prev.status !== 'ready' || state.version !== prev.version) {
      stopWatchers();
      void start(state.chain);
    }
  });

  return () => {
    unsubscribe();
    stop();
  };
}
