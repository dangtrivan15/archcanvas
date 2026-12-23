import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore, declaredBaseEntry } from '@/store/baseStore';
import { asSentence } from '@/storage/errorText';
import { PinError, parsePin, type PinErrorKind } from '@/storage/pins/pin';
import { updatePinnedProject } from '@/lib/baseCommands';
import { useSession } from '@/session';
import type { ResolvedProject } from '@/storage/fileResolver';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer disabled:cursor-default disabled:opacity-50';

/** Whether this project's own `extends` entry names a pin but no `rev`: the case Pin to latest fixes. */
function ownEntryLacksRev(project: ResolvedProject | null): boolean {
  if (!project?.extends) return false;
  try {
    parsePin(project.extends, declaredBaseEntry(project));
    return false;
  } catch (err) {
    return err instanceof PinError && err.kind === 'no-rev';
  }
}

/** Failures that can pass on their own, so loading again may work. */
const RETRYABLE: ReadonlySet<PinErrorKind | undefined> = new Set(['rate-limited', 'network']);

/** One line per state of the base project of an extending project. */
export function ExtendsBanner() {
  const session = useSession();
  const extending = useFileStore((s) => s.extendsBase);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName) ?? extending;
  const message = useBaseStore((s) => s.message);
  const downloading = useBaseStore((s) => s.downloading);
  const repo = useBaseStore((s) => s.repo);
  const failureKind = useBaseStore((s) => s.failureKind);
  const load = useBaseStore((s) => s.load);
  const project = useFileStore((s) => s.project);

  const visible = !!extending && status !== 'idle' && (status !== 'ready' || !!message || downloading);
  const variant = !downloading && (status === 'failed' || status === 'needs-cli' || status === 'not-saved') ? 'warning' : 'info';
  // Theme tokens that stay readable in every palette: accent for information; the warning
  // background with the plain foreground colour (the warning foreground token is too faint in
  // some light palettes) and a heavy edge for problems.
  const colours =
    variant === 'warning'
      ? 'bg-warning text-foreground border-warning-border border-l-4'
      : 'bg-accent text-accent-foreground border-border';
  const name = <em>{baseName}</em>;
  const retry = (
    <button type="button" className={BUTTON} onClick={() => void load()}>
      Retry
    </button>
  );

  let content: React.ReactNode = null;
  if (downloading) {
    content = <>Downloading {name}&hellip;</>;
  } else {
    switch (status) {
      case 'loading':
        content = <>Loading {name}&hellip;</>;
        break;
      case 'needs-cli':
        // The web app never holds a GitHub token (page scripts and extensions could read it): the CLI downloads
        // a private repository into this folder, and the next load uses that verified copy.
        content = (
          <>
            Can&apos;t load {name}: {repo ?? baseName} is private or doesn&apos;t exist. If it&apos;s private, download it
            with the CLI: run <code>archcanvas validate</code> in this project&apos;s folder (it uses your gh login or
            GH_TOKEN; the web app never holds GitHub tokens), then Retry.
            {retry}
          </>
        );
        break;
      case 'not-saved':
        // Nothing to retry: this copy never downloads.
        content = (
          <>
            The base project {name} wasn&apos;t saved with this copy. Showing this project&apos;s own parts.
          </>
        );
        break;
      case 'failed':
        content = (
          <FailedLine name={name} message={message ?? ''}>
            {ownEntryLacksRev(project) && (
              <button type="button" className={BUTTON} onClick={() => void updatePinnedProject(session, project!.extends!)}>
                Pin to latest
              </button>
            )}
            {failureKind === 'rate-limited' && (
              <> Or, with your gh login or GH_TOKEN, run <code>archcanvas validate</code> in this project&apos;s folder.</>
            )}
            {RETRYABLE.has(failureKind) && retry}
          </FailedLine>
        );
        break;
      case 'ready':
        content = <>{message}</>;
        break;
    }
  }

  return (
    <AnimatedBanner visible={visible} variant={variant} className={colours}>
      {content}
    </AnimatedBanner>
  );
}

function FailedLine({ name, message, children }: { name: React.ReactNode; message: string; children: React.ReactNode }) {
  return (
    <>
      Can&apos;t load {name}: {asSentence(message)} Showing only this project&apos;s files.
      {children}
    </>
  );
}
