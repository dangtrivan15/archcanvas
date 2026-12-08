import { createDiskWatcher, type DiskWatcher } from '../storage/diskWatcher';
import { useBaseStore } from './baseStore';

const RELOAD_DEBOUNCE_MS = 300;

/**
 * Watches the base projects' files, as the last load read them, and reloads the base when
 * one changes (debounced, so a multi-file write reloads once). One watcher per base
 * filesystem. A reload restarts the watchers on the new file list. A failed reload keeps watching (an agent
 * often passes through an unparseable file), so the next change can bring the base back. These changes never
 * go through `diskSyncStore`: nothing in a base is this project's to resolve.
 * Returns a function that stops watching.
 */
export function watchBaseFiles(): () => void {
  let watchers: DiskWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stopWatchers = () => {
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

  const unsubscribe = useBaseStore.subscribe((state, prev) => {
    if (state.watch === prev.watch) return;
    stopWatchers();
    const watching = state.status === 'ready' || state.status === 'failed';
    if (!watching || state.watch.length === 0) {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      return;
    }
    // The hashes are what the load read, so a change made after that read shows on the first poll.
    watchers = state.watch.map(({ fs, files }) =>
      createDiskWatcher(fs, { watched: () => files, onBatch: scheduleReload }),
    );
  });

  return () => {
    unsubscribe();
    stop();
  };
}
