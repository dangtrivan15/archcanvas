import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { ExtendsBanner } from '@/components/layout/ExtendsBanner';
import { useFileStore } from '@/store/fileStore';
import { useBaseStore } from '@/store/baseStore';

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

describe('ExtendsBanner', () => {
  const setBase = (s: Record<string, unknown>) =>
    useBaseStore.setState({ baseName: 'core', message: undefined, downloading: false, ...s });
  const realSubmit = useBaseStore.getState().submitToken;

  beforeEach(() => {
    useFileStore.setState({ extendsBase: undefined });
    useBaseStore.setState({
      status: 'idle',
      baseName: undefined,
      message: undefined,
      owner: undefined,
      repo: undefined,
      tokenRefused: false,
      downloading: false,
      failureKind: undefined,
      submitToken: realSubmit,
    });
  });

  it('renders nothing for a plain project', () => {
    render(<ExtendsBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('each status renders its line', () => {
    useFileStore.setState({ extendsBase: 'core' });
    const { rerender } = render(<ExtendsBanner />);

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

  it('ready renders no banner (the status bar shows extends core)', () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'ready' });
    render(<ExtendsBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('no state offers a Choose folder or Allow access button', () => {
    useFileStore.setState({ extendsBase: 'core' });
    const { rerender } = render(<ExtendsBanner />);
    for (const status of ['loading', 'failed', 'ready'] as const) {
      act(() => setBase({ status, message: 'some reason' }));
      rerender(<ExtendsBanner />);
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByText(/Choose folder|Allow access/)).toBeNull();
    }
  });

  it('downloading says "Downloading core…"', () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'loading', downloading: true });
    render(<ExtendsBanner />);
    expect(screen.getByRole('status').textContent).toBe('Downloading core\u2026');
  });

  it("failed shows the message and \"Showing only this project's files.\"", () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({
      status: 'failed',
      message: 'projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).',
    });
    render(<ExtendsBanner />);
    expect(screen.getByRole('status').textContent).toBe(
      "Can't load core: projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported). Showing only this project's files.",
    );
  });

  it('needs-token shows a password field, Save, and the token page link', () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'needs-token', owner: 'acme', repo: 'acme/core' });
    render(<ExtendsBanner />);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain(
      'acme/core is private or doesn\'t exist. Paste a GitHub token that can read acme\'s repositories (fine-grained, read-only "Contents" is enough).',
    );
    const field = screen.getByLabelText('GitHub token for acme');
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://github.com/settings/personal-access-tokens/new');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('Save hands the trimmed token to submitToken for that owner, and is off while the field is empty', () => {
    const submitToken = vi.fn(async () => {});
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'needs-token', owner: 'acme', repo: 'acme/core', submitToken });
    render(<ExtendsBanner />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('GitHub token for acme'), { target: { value: '  github_pat_x  ' } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(submitToken).toHaveBeenCalledWith('acme', 'github_pat_x');
  });

  it('needs-token after a refused token says so', () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'needs-token', owner: 'acme', repo: 'acme/core', tokenRefused: true });
    render(<ExtendsBanner />);
    const text = screen.getByRole('status').textContent;
    expect(text).toContain('GitHub refused the saved token for acme.');
    expect(text).not.toContain('is private');
    expect(screen.getByLabelText('GitHub token for acme')).toHaveAttribute('type', 'password');
  });

  it('ready with a notice shows the notice', () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'ready', message: 'https://github.com/acme/core@aaaaaaa: the downloaded copy was changed or incomplete, so it is being downloaded again' });
    render(<ExtendsBanner />);
    expect(screen.getByRole('status').textContent).toBe(
      'https://github.com/acme/core@aaaaaaa: the downloaded copy was changed or incomplete, so it is being downloaded again',
    );
  });
});
