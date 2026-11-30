import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';

/** Shown while an extending project is open: only its own files are visible until the combined view ships. */
export function ExtendsBanner() {
  const base = useFileStore((s) => s.extendsBase);
  return (
    <AnimatedBanner visible={!!base} variant="info">
      This project extends <em>{base}</em>. The combined view arrives in a later release.
    </AnimatedBanner>
  );
}
