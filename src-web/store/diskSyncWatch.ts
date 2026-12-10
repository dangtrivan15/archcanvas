import { createDiskWatcher, type DiskWatcher } from '../storage/diskWatcher';
import { filesOnDisk, noteSessionFile } from '../storage/sessionFiles';
import { useFileStore } from './fileStore';
import { useDiskSyncStore } from './diskSyncStore';

/**
 * Watches the open project's files for edits made outside the app, while the project is
 * loaded. A full reload keeps the status 'loaded', so it doesn't restart the watcher; the
 * watcher reads its paths fresh on every tick. Returns a function that stops watching.
 */
export function watchProjectFiles(): () => void {
  let watcher: DiskWatcher | null = null;
  const stop = () => {
    watcher?.stop();
    watcher = null;
  };

  const unsubscribe = useFileStore.subscribe((state, prev) => {
    if (state.status === 'loaded' && state.fs && state.status !== prev.status) {
      const fs = state.fs;
      stop();
      useDiskSyncStore.getState().reset();
      watcher = createDiskWatcher(fs, {
        watched: () => useDiskSyncStore.getState().watchedPaths(),
        onBatch: (changes) => useDiskSyncStore.getState().applyBatch(changes, fs),
        // A file added after the project opened (an agent's, say) must not become a new canvas's name.
        onTick: async () => {
          const names = await filesOnDisk(fs);
          const now = useFileStore.getState();
          if (now.status === 'loaded' && now.fs === fs) for (const name of names) noteSessionFile(name);
        },
      });
    } else if (state.status !== 'loaded' && prev.status === 'loaded') {
      stop();
    }
  });

  return () => {
    unsubscribe();
    stop();
  };
}
