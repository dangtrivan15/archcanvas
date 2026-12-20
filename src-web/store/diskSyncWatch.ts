import { createDiskWatcher, type DiskWatcher } from '../storage/diskWatcher';
import { filesOnDisk, noteSessionFile } from '../storage/sessionFiles';
import { createNodeDefWatcher, type NodeDefWatcher } from '../core/registry/watcher';
import { useFileStore } from './fileStore';
import { useRegistryStore } from './registryStore';
import { useDiskSyncStore } from './diskSyncStore';

type FileState = ReturnType<typeof useFileStore.getState>;

/** True when the open project's source is watched. A bare file system with no source is watched. Read at each change. */
const watchedSource = (state: FileState) => !state.source || state.source.capabilities.watch;

/** A project just became loaded, or loaded again from another source. */
const startedLoading = (state: FileState, prev: FileState) =>
  state.status === 'loaded' && !!state.fs && (state.status !== prev.status || state.source !== prev.source);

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
    if (startedLoading(state, prev)) {
      const fs = state.fs!;
      stop();
      useDiskSyncStore.getState().reset();
      // A copy never changes under us, and a poll would only read what the opening already did.
      if (!watchedSource(state)) return;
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

/**
 * Watches the open project's own node types for edits made outside the app, and reloads them.
 * Starts only for a watched source; a reload re-runs the type loader, which a copy must never do.
 * Returns a function that stops watching.
 */
export function watchProjectTypes(): () => void {
  let watcher: NodeDefWatcher | null = null;
  const stop = () => {
    watcher?.stop();
    watcher = null;
  };

  const unsubscribe = useFileStore.subscribe((state, prev) => {
    if (startedLoading(state, prev)) {
      const fs = state.fs!;
      stop();
      if (!watchedSource(state)) return;
      watcher = createNodeDefWatcher(fs, () => useRegistryStore.getState().reloadProjectLocal(fs));
    } else if (state.status !== 'loaded' && prev.status === 'loaded') {
      stop();
    }
  });

  return () => {
    unsubscribe();
    stop();
  };
}
