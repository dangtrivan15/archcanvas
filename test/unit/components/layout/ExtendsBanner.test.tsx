import 'fake-indexeddb/auto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act, fireEvent } from '@testing-library/react';
import { ExtendsBanner } from '@/components/layout/ExtendsBanner';
import { useBaseStore } from '@/store/baseStore';
import * as commands from '@/lib/baseCommands';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../../helpers/session';

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: Record<string, unknown>) => {
      const { initial: _i, animate: _a, exit: _e, transition: _t, ...rest } = props;
      return <div {...rest}>{children as React.ReactNode}</div>;
    },
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

describe('ExtendsBanner', () => {
  const setBase = (s: Record<string, unknown>) =>
    session.base.setState({ baseName: 'core', message: undefined, downloading: false, ...s });
  const realLoad = useBaseStore.getState().load;

  beforeEach(() => {
    session.file.setState({ extendsBase: undefined });
    session.base.setState({
      status: 'idle',
      baseName: undefined,
      message: undefined,
      repo: undefined,
      downloading: false,
      failureKind: undefined,
      load: realLoad,
    });
  });

  it('renders nothing for a plain project', () => {
    renderInSession(<ExtendsBanner />, session);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('each status renders its line', () => {
    session.file.setState({ extendsBase: 'core' });
    const { rerender } = renderInSession(<ExtendsBanner />, session);

    act(() => setBase({ status: 'loading' }));
    expect(screen.getByRole('status').textContent).toBe('Loading core\u2026');
    expect(screen.queryByRole('button')).toBeNull();

    act(() => setBase({ status: 'failed', message: 'no project found there' }));
    expect(screen.getByRole('status').textContent).toBe(
      "Can't load core: no project found there. Showing only this project's files.",
    );
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<ExtendsBanner />);
  });

  it('not-saved shows the warning text with no retry button', () => {
    session.file.setState({ extendsBase: 'core' });
    renderInSession(<ExtendsBanner />, session);
    act(() => setBase({ status: 'not-saved', failureKind: 'not-saved' }));
    const banner = screen.getByRole('status');
    expect(banner.textContent).toBe(
      "The base project core wasn't saved with this copy. Showing this project's own parts.",
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(banner.className).toContain('bg-warning');
  });

  it('ready renders no banner (the status bar shows extends core)', () => {
    session.file.setState({ extendsBase: 'core' });
    setBase({ status: 'ready' });
    renderInSession(<ExtendsBanner />, session);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('no state offers a Choose folder or Allow access button', () => {
    session.file.setState({ extendsBase: 'core' });
    const { rerender } = renderInSession(<ExtendsBanner />, session);
    for (const status of ['loading', 'failed', 'ready'] as const) {
      act(() => setBase({ status, message: 'some reason' }));
      rerender(<ExtendsBanner />);
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByText(/Choose folder|Allow access/)).toBeNull();
    }
  });

  it('downloading says "Downloading core…"', () => {
    session.file.setState({ extendsBase: 'core' });
    setBase({ status: 'loading', downloading: true });
    renderInSession(<ExtendsBanner />, session);
    expect(screen.getByRole('status').textContent).toBe('Downloading core\u2026');
  });

  it("failed shows the message and \"Showing only this project's files.\"", () => {
    session.file.setState({ extendsBase: 'core' });
    setBase({
      status: 'failed',
      message: 'projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).',
    });
    renderInSession(<ExtendsBanner />, session);
    expect(screen.getByRole('status').textContent).toBe(
      "Can't load core: projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported). Showing only this project's files.",
    );
  });

  it('needs-cli says to download the repository with the CLI, then Retry', () => {
    session.file.setState({ extendsBase: 'core' });
    setBase({ status: 'needs-cli', repo: 'acme/core', failureKind: 'needs-token' });
    renderInSession(<ExtendsBanner />, session);
    expect(screen.getByRole('status').textContent).toContain(
      "Can't load core: acme/core is private or doesn't exist. If it's private, download it with the CLI: run archcanvas validate in this project's folder (it uses your gh login or GH_TOKEN; the web app never holds GitHub tokens), then Retry.",
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('Retry loads the base again', () => {
    const load = vi.fn(async () => {});
    session.file.setState({ extendsBase: 'core' });
    setBase({ status: 'needs-cli', repo: 'acme/core', failureKind: 'needs-token', load });
    renderInSession(<ExtendsBanner />, session);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('no state asks for a GitHub token', () => {
    session.file.setState({ extendsBase: 'core' });
    const { rerender } = renderInSession(<ExtendsBanner />, session);
    const states = [
      { status: 'needs-cli', repo: 'acme/core', failureKind: 'needs-token' },
      { status: 'failed', message: 'x', failureKind: 'not-found', repo: 'acme/core' },
      { status: 'failed', message: 'x', failureKind: 'rate-limited', repo: 'acme/core' },
      { status: 'failed', message: 'x', failureKind: 'network', repo: 'acme/core' },
    ];
    for (const state of states) {
      act(() => setBase(state));
      rerender(<ExtendsBanner />);
      expect(screen.getByRole('status').querySelector('input')).toBeNull();
      expect(screen.queryByRole('link')).toBeNull();
      expect(screen.getByRole('status').textContent).not.toMatch(/paste|token page/i);
    }
  });

  it('ready with a notice shows the notice', () => {
    session.file.setState({ extendsBase: 'core' });
    setBase({ status: 'ready', message: 'https://github.com/acme/core@aaaaaaa: the downloaded copy was changed or incomplete, so it was downloaded again' });
    renderInSession(<ExtendsBanner />, session);
    expect(screen.getByRole('status').textContent).toBe(
      'https://github.com/acme/core@aaaaaaa: the downloaded copy was changed or incomplete, so it was downloaded again',
    );
  });
});

describe('ExtendsBanner actions', () => {
  const realLoad = useBaseStore.getState().load;
  const projectWith = (entry: Record<string, unknown>) => {
    const root = { filePath: 'archcanvas/main.yaml', data: { apiVersion: 'v1', extends: 'core', projects: { core: entry } } };
    return { root, canvases: new Map(), byFile: new Map(), errors: [], extends: 'core' } as never;
  };
  const OWN_NO_REV = { git: 'https://github.com/acme/core' };
  const OWN_WITH_REV = { git: 'https://github.com/acme/core', rev: 'a'.repeat(40) };

  beforeEach(() => {
    session.file.setState({ extendsBase: 'core', project: projectWith(OWN_WITH_REV) });
    session.base.setState({
      status: 'idle', baseName: 'core', message: undefined, repo: undefined,
      downloading: false, failureKind: undefined, load: realLoad,
    });
  });

  it('Pin to latest shows when this project\'s own extends entry has no rev, and updates that pin', () => {
    session.file.setState({ project: projectWith(OWN_NO_REV) });
    session.base.setState({ status: 'failed', message: 'projects.core has no rev yet', failureKind: 'no-rev' });
    const update = vi.spyOn(commands, 'updatePinnedProject').mockResolvedValue();
    renderInSession(<ExtendsBanner />, session);
    fireEvent.click(screen.getByRole('button', { name: 'Pin to latest' }));
    expect(update.mock.calls.at(-1)?.[0]).toBe(session);
    expect(update.mock.calls.at(-1)?.[1]).toBe('core');
    update.mockRestore();
  });

  it('a no-rev failure from an entry inside the base offers no Pin to latest', () => {
    session.base.setState({ status: 'failed', message: 'projects.platform has no rev yet', failureKind: 'no-rev' });
    renderInSession(<ExtendsBanner />, session);
    expect(screen.queryByRole('button', { name: 'Pin to latest' })).toBeNull();
  });

  it('failed and needs-cli look different from the info line', () => {
    const { rerender } = renderInSession(<ExtendsBanner />, session);
    act(() => session.base.setState({ status: 'loading' }));
    const info = screen.getByRole('status').className;
    expect(info).toContain('bg-accent');
    expect(info).not.toContain('bg-warning');
    for (const state of [{ status: 'failed', message: 'x' }, { status: 'needs-cli', repo: 'acme/core' }]) {
      act(() => session.base.setState(state as never));
      rerender(<ExtendsBanner />);
      const cls = screen.getByRole('status').className;
      expect(cls).toContain('bg-warning');
      expect(cls).toContain('text-foreground');
      expect(cls).toContain('border-l-4');
      expect(cls).not.toContain('bg-accent');
    }
  });

  it('a rate limit or a network failure offers Retry', () => {
    const load = vi.fn(async () => {});
    const { rerender } = renderInSession(<ExtendsBanner />, session);
    for (const failureKind of ['rate-limited', 'network'] as const) {
      act(() => session.base.setState({ status: 'failed', message: 'x', failureKind, repo: 'acme/core', load }));
      rerender(<ExtendsBanner />);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    }
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a rate limit also offers the signed-in CLI; a network failure does not', () => {
    const { rerender } = renderInSession(<ExtendsBanner />, session);
    const cli = "Or, with your gh login or GH_TOKEN, run archcanvas validate in this project's folder.";
    act(() => session.base.setState({ status: 'failed', message: 'x', failureKind: 'rate-limited', repo: 'acme/core' }));
    rerender(<ExtendsBanner />);
    expect(screen.getByRole('status').textContent).toContain(cli);
    act(() => session.base.setState({ status: 'failed', message: 'x', failureKind: 'network', repo: 'acme/core' }));
    rerender(<ExtendsBanner />);
    expect(screen.getByRole('status').textContent).not.toContain('archcanvas validate');
  });

  it('a failure that retrying cannot fix offers no Retry', () => {
    const { rerender } = renderInSession(<ExtendsBanner />, session);
    for (const failureKind of ['not-found', 'rev-not-found', 'path-not-found', 'invalid'] as const) {
      act(() => session.base.setState({ status: 'failed', message: 'x', failureKind, repo: 'acme/core' }));
      rerender(<ExtendsBanner />);
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    }
  });
});
