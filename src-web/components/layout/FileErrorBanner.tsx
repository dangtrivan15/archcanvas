import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useSession } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { useOpenStore } from '@/shell/openStore';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer';

/**
 * A failed Open, Open Recent or save that left the screen as it was: shown until dismissed or
 * until the next open or save. A failure that puts the start screen in its error state, or
 * arrives while it is in one, shows there instead (ProjectGate).
 */
export function FileErrorBanner({ className }: { className?: string }) {
  const session = useSession();
  // The page's failure to open a project, else the open project's own (a save, a template). A failure that
  // puts the start screen in its error state, from either, shows there.
  const status = useFileStore((s) => s.status);
  const pageError = useOpenStore((s) => (s.errorCard || status === 'error' ? null : s.error));
  const sessionError = useFileStore((s) => (s.status === 'error' ? null : s.error));
  const error = pageError ?? sessionError;
  return (
    <AnimatedBanner visible={!!error} variant="error" className={className}>
      {error}
      <button type="button" className={BUTTON} onClick={() => {
          useOpenStore.getState().dismissError();
          session.file.setState({ error: null });
        }}>
        Dismiss
      </button>
    </AnimatedBanner>
  );
}
