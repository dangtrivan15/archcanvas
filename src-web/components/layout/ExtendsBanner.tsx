import { useEffect, useState } from 'react';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore, declaredBaseEntry } from '@/store/baseStore';
import { asSentence } from '@/storage/errorText';
import { PinError, parsePin } from '@/storage/pins/pin';
import { getToken } from '@/platform/githubTokens';
import { updatePinnedProject } from '@/lib/baseCommands';

/** GitHub's page for creating a fine-grained personal access token. */
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer disabled:cursor-default disabled:opacity-50';

/** Whether this project's own `extends` entry names a pin but no `rev`: the case Pin to latest fixes. */
function ownEntryLacksRev(project: ReturnType<typeof useFileStore.getState>['project']): boolean {
  if (!project?.extends) return false;
  try {
    parsePin(project.extends, declaredBaseEntry(project));
    return false;
  } catch (err) {
    return err instanceof PinError && err.kind === 'no-rev';
  }
}

/** Whether a token is stored for `owner`; false until known and when the store can't be read. */
function useHasToken(owner: string | undefined, enabled: boolean): boolean {
  const [withToken, setWithToken] = useState<string>();
  useEffect(() => {
    if (!enabled || owner === undefined) return;
    let live = true;
    getToken(owner).then(
      (t) => live && setWithToken(t !== undefined ? owner : undefined),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [owner, enabled]);
  return enabled && owner !== undefined && withToken === owner;
}

/** One line per state of the base project of an extending project. */
export function ExtendsBanner() {
  const extending = useFileStore((s) => s.extendsBase);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName) ?? extending;
  const message = useBaseStore((s) => s.message);
  const downloading = useBaseStore((s) => s.downloading);
  const owner = useBaseStore((s) => s.owner);
  const repo = useBaseStore((s) => s.repo);
  const tokenRefused = useBaseStore((s) => s.tokenRefused);
  const failureKind = useBaseStore((s) => s.failureKind);
  const project = useFileStore((s) => s.project);
  const failed = status === 'failed' && !downloading;
  const hasToken = useHasToken(owner, failed && failureKind === 'not-found');

  const visible = !!extending && status !== 'idle' && (status !== 'ready' || !!message || downloading);
  const variant = !downloading && (status === 'failed' || status === 'needs-token') ? 'warning' : 'info';
  // Theme tokens that stay readable in every palette: accent for information; the warning
  // background with the plain foreground colour (the warning foreground token is too faint in
  // some light palettes) and a heavy edge for problems.
  const colours =
    variant === 'warning'
      ? 'bg-warning text-foreground border-warning-border border-l-4'
      : 'bg-accent text-accent-foreground border-border';
  const name = <em>{baseName}</em>;

  let content: React.ReactNode = null;
  if (downloading) {
    content = <>Downloading {name}&hellip;</>;
  } else {
    switch (status) {
      case 'loading':
        content = <>Loading {name}&hellip;</>;
        break;
      case 'needs-token':
        content = owner !== undefined ? <TokenForm owner={owner} repo={repo ?? baseName} refused={tokenRefused} /> : null;
        break;
      case 'failed':
        content = (
          <FailedLine name={name} message={message ?? ''}>
            {ownEntryLacksRev(project) && (
              <button type="button" className={BUTTON} onClick={() => void updatePinnedProject(project!.extends!)}>
                Pin to latest
              </button>
            )}
            {owner !== undefined && ((failureKind === 'not-found' && hasToken) || failureKind === 'rate-limited') && (
              <TokenForm owner={owner} replace={failureKind === 'not-found'} />
            )}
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

/** Asks for a token that can read `owner`'s repositories; Save stores it and loads the base again. */
function TokenForm({ owner, repo, refused = false, replace = false }: { owner: string; repo?: string; refused?: boolean; replace?: boolean }) {
  const submitToken = useBaseStore((s) => s.submitToken);
  const [token, setToken] = useState('');
  const value = token.trim();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value) void submitToken(owner, value);
      }}
    >
      {repo !== undefined && (
        <>
          {refused ? (
            <>GitHub refused the saved token for {owner}.</>
          ) : (
            <>{repo} is private or doesn&apos;t exist.</>
          )}{' '}
        </>
      )}
      {replace ? 'The saved token may not cover this repository. ' : ''}Paste a GitHub token that can read {owner}&apos;s
      repositories (fine-grained, read-only &quot;Contents&quot; is enough).
      <input
        type="password"
        aria-label={`GitHub token for ${owner}`}
        autoComplete="off"
        spellCheck={false}
        value={token}
        onChange={(e) => setToken(e.target.value)}
        className="ml-2 w-56 rounded border border-current bg-transparent px-1.5 py-0.5 outline-none focus:ring-1 focus:ring-current"
      />
      <button type="submit" className={BUTTON} disabled={!value}>
        {replace ? 'Replace token' : 'Save'}
      </button>
      <a href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer" className="ml-2 underline">
        Create a token on GitHub
      </a>
    </form>
  );
}
