import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';

const buttonClass = 'ml-2 rounded border border-current px-2 py-0.5 text-xs font-medium hover:bg-white/10';

/** One line per state of the base project of an extending project. */
export function ExtendsBanner() {
  const extending = useFileStore((s) => s.extendsBase);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName) ?? extending;
  const declaredPath = useBaseStore((s) => s.declaredPath);
  const message = useBaseStore((s) => s.message);
  const chooseFolder = useBaseStore((s) => s.chooseFolder);
  const allowAccess = useBaseStore((s) => s.allowAccess);

  const visible = !!extending && status !== 'idle' && (status !== 'ready' || !!message);
  const variant = status === 'failed' ? 'warning' : 'info';
  const name = <em>{baseName}</em>;

  let content: React.ReactNode = null;
  switch (status) {
    case 'loading':
      content = <>Loading {name}&hellip;</>;
      break;
    case 'needs-folder':
      content = (
        <>
          This project extends {name} at <code>{declaredPath}</code>. Choose that folder to see the combined view.
          <button type="button" className={buttonClass} onClick={() => void chooseFolder(baseName ?? '')}>
            Choose folder
          </button>
          {message && <div className="mt-1 text-xs">{message}</div>}
        </>
      );
      break;
    case 'needs-permission':
      content = (
        <>
          Allow access to {name} (<code>{declaredPath}</code>) to see the combined view.
          <button type="button" className={buttonClass} onClick={() => void allowAccess(baseName ?? '')}>
            Allow access
          </button>
          {message && <div className="mt-1 text-xs">{message}</div>}
        </>
      );
      break;
    case 'failed':
      content = <>Can&apos;t load {name}: {message}. Showing only this project&apos;s files.</>;
      break;
    case 'ready':
      // The picker was used again and refused the folder; the combined view stays.
      content = <>{message}</>;
      break;
  }

  return (
    <AnimatedBanner visible={visible} variant={variant}>
      {content}
    </AnimatedBanner>
  );
}
