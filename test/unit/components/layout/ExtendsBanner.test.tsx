import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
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
    useBaseStore.setState({ baseName: 'core', declaredPath: '../core', message: undefined, ...s });

  beforeEach(() => {
    useFileStore.setState({ extendsBase: undefined });
    useBaseStore.setState({ status: 'idle', baseName: undefined, declaredPath: undefined, message: undefined });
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
});
