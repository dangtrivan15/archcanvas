import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';

/** One line per state of the base project of an extending project. */
export function ExtendsBanner() {
  const extending = useFileStore((s) => s.extendsBase);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName) ?? extending;
  const message = useBaseStore((s) => s.message);

  const visible = !!extending && status !== 'idle' && (status !== 'ready' || !!message);
  const variant = status === 'failed' ? 'warning' : 'info';
  const name = <em>{baseName}</em>;

  let content: React.ReactNode = null;
  switch (status) {
    case 'loading':
      content = <>Loading {name}&hellip;</>;
      break;
    case 'failed':
      content = <>Can&apos;t load {name}: {message}. Showing only this project&apos;s files.</>;
      break;
    case 'ready':
      content = <>{message}</>;
      break;
  }

  return (
    <AnimatedBanner visible={visible} variant={variant}>
      {content}
    </AnimatedBanner>
  );
}
