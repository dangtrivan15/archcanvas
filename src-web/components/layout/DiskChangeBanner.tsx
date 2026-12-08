import { useState } from 'react';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useNavigationStore } from '@/store/navigationStore';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { asSentence } from '@/storage/errorText';

export const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-white/10 cursor-pointer';

/** Shown when the open canvas's file changed on disk and the app did not take it silently. */
export function DiskChangeBanner() {
  const canvasId = useNavigationStore((s) => s.currentCanvasId);
  const conflict = useDiskSyncStore((s) => s.conflicts.get(canvasId));
  const issue = useDiskSyncStore((s) => s.readOnly.get(canvasId));
  const keepMine = useDiskSyncStore((s) => s.keepMine);
  const loadFromDisk = useDiskSyncStore((s) => s.loadFromDisk);
  const compare = useDiskSyncStore((s) => s.compare);
  const overwrite = useDiskSyncStore((s) => s.overwrite);

  const [failure, setFailure] = useState<string | null>(null);

  function run(label: string, action: () => Promise<void>) {
    setFailure(null);
    action().catch((err: unknown) => {
      console.error(`[DiskChangeBanner] ${label} failed`, err);
      setFailure(`Couldn't ${label}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  if (!conflict && !issue) return null;

  if (conflict) {
    const verb = conflict.kind === 'deleted' ? 'was deleted' : 'changed';
    const message = conflict.fullReload
      ? "This project's extends or projects list changed on disk. Load from disk reloads the whole project and discards unsaved changes."
      : conflict.kind === 'unlinked'
        ? 'This subsystem was removed from its parent on disk, and you have unsaved changes.'
        : conflict.origin === 'save'
          ? conflict.kind === 'deleted'
            ? 'This file was deleted on disk since you opened it. Saving would recreate it.'
            : 'This file changed on disk since you opened it. Saving would overwrite it.'
          : `This file ${verb} on disk, and you have unsaved changes.`;
    const showCompare = conflict.kind === 'changed' && !conflict.fullReload;
    // A deleted main.yaml has nothing to load, and the project can't drop its root.
    const showLoad = !(conflict.canvasId === ROOT_CANVAS_KEY && conflict.disk === null);
    return (
      <AnimatedBanner visible variant="warning">
        {message}
        {conflict.origin === 'save' ? (
          <button type="button" className={BUTTON} onClick={() => run('overwrite', () => overwrite(canvasId))}>
            Overwrite
          </button>
        ) : (
          <button type="button" className={BUTTON} onClick={() => { setFailure(null); keepMine(canvasId); }}>
            Keep mine
          </button>
        )}
        {showLoad && (
          <button type="button" className={BUTTON} onClick={() => run('load from disk', () => loadFromDisk(canvasId))}>
            Load from disk
          </button>
        )}
        {showCompare && (
          <button type="button" className={BUTTON} onClick={() => { setFailure(null); compare(canvasId); }}>
            Compare
          </button>
        )}
        {failure && <div role="alert" className="mt-1">{failure}</div>}
      </AnimatedBanner>
    );
  }

  // A read-only canvas whose file could not be read at all: it was deleted.
  if (issue!.code === 'ref-load-failed') {
    return (
      <AnimatedBanner visible variant="error" role="status">
        {issue!.target ?? issue!.file} was deleted on disk. The canvas is read-only until the file is restored.
      </AnimatedBanner>
    );
  }

  return (
    <AnimatedBanner visible variant="error" role="status">
      {issue!.file} cannot be loaded: {asSentence(issue!.message)} The canvas is read-only until the file is fixed.
    </AnimatedBanner>
  );
}
