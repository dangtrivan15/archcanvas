import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer';

/**
 * A failed Open, Open Recent or save that left the screen as it was: shown until dismissed or
 * until the next open or save. A failure that puts the start screen in its error state shows
 * there instead (ProjectGate).
 */
export function FileErrorBanner({ className }: { className?: string }) {
  const error = useFileStore((s) => (s.status === 'error' ? null : s.error));
  return (
    <AnimatedBanner visible={!!error} variant="error" className={className}>
      {error}
      <button type="button" className={BUTTON} onClick={() => useFileStore.setState({ error: null })}>
        Dismiss
      </button>
    </AnimatedBanner>
  );
}
