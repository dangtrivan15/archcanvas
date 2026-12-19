import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useUiStore } from '@/store/uiStore';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer';

/**
 * Shown once a file the app loads on demand failed to load: most often ArchCanvas was updated
 * since this page opened (the file's name changed), else the connection dropped. Until the page
 * reloads, what needs that code (opening a folder, for one) fails.
 */
export function AppUpdatedBanner({ className }: { className?: string }) {
  const appUpdated = useUiStore((s) => s.appUpdated);
  return (
    <AnimatedBanner visible={appUpdated} variant="info" className={className}>
      Part of ArchCanvas couldn't load: it was updated since this page opened, or the connection dropped. Reload to keep working.
      <button type="button" className={BUTTON} onClick={() => window.location.reload()}>
        Reload
      </button>
    </AnimatedBanner>
  );
}
