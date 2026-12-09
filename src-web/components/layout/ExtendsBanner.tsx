import { useState } from 'react';
import { AnimatedBanner } from '@/components/ui/animated-banner';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';
import { asSentence } from '@/storage/errorText';
import { cn } from '@/lib/utils';

/** GitHub's page for creating a fine-grained personal access token. */
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

const BUTTON =
  'ml-2 rounded border border-current px-1.5 py-0.5 font-medium hover:bg-foreground/10 cursor-pointer disabled:cursor-default disabled:opacity-50';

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

  const visible = !!extending && status !== 'idle' && (status !== 'ready' || !!message || downloading);
  const variant = !downloading && (status === 'failed' || status === 'needs-token') ? 'warning' : 'info';
  // The theme's accent colours keep the text readable in light and dark palettes alike.
  const colours = cn('bg-accent text-accent-foreground', variant === 'warning' ? 'border-warning-border' : 'border-border');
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
        content = <>Can&apos;t load {name}: {asSentence(message ?? '')} Showing only this project&apos;s files.</>;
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

/** Asks for a token that can read `owner`'s repositories; Save stores it and loads the base again. */
function TokenForm({ owner, repo, refused }: { owner: string; repo?: string; refused: boolean }) {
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
      {refused ? (
        <>GitHub refused the saved token for {owner}.</>
      ) : (
        <>{repo} is private or doesn&apos;t exist.</>
      )}{' '}
      Paste a GitHub token that can read {owner}&apos;s repositories (fine-grained, read-only &quot;Contents&quot; is
      enough).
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
        Save
      </button>
      <a href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer" className="ml-2 underline">
        Create a token on GitHub
      </a>
    </form>
  );
}
