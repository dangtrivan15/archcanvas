import { useState } from 'react';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useUiStore } from '@/store/uiStore';
import { useConnectivityStore } from '@/store/connectivityStore';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer';

/**
 * Two reasons to reload, one banner:
 * - a file the app loads on demand failed to load: most often ArchCanvas was updated since this
 *   page opened (the file's name changed), else the connection dropped. Until the page reloads,
 *   what needs that code (opening a folder, for one) fails;
 * - a newer build is installed and waiting. Nothing is broken, so this one can be dismissed.
 */
export function AppUpdatedBanner({ className }: { className?: string }) {
  const appUpdated = useUiStore((s) => s.appUpdated);
  const updateWaiting = useConnectivityStore((s) => s.updateWaiting);
  const [dismissed, setDismissed] = useState(false);
  const reload = (
    <button type="button" className={BUTTON} onClick={() => window.location.reload()}>
      Reload
    </button>
  );
  if (appUpdated) {
    return (
      <AnimatedBanner visible variant="info" className={className}>
        Part of ArchCanvas couldn't load: it was updated since this page opened, or the connection dropped. Reload to keep working.
        {reload}
      </AnimatedBanner>
    );
  }
  return (
    <AnimatedBanner visible={updateWaiting && !dismissed} variant="info" className={className}>
      A newer version of ArchCanvas is ready. Reload to use it.
      {reload}
      <button type="button" className={BUTTON} onClick={() => setDismissed(true)}>
        Dismiss
      </button>
    </AnimatedBanner>
  );
}
