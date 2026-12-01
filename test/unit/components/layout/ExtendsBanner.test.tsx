import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ExtendsBanner } from '@/components/layout/ExtendsBanner';
import { useFileStore } from '@/store/fileStore';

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
  beforeEach(() => useFileStore.setState({ extendsBase: undefined }));

  it('renders nothing for a plain project', () => {
    render(<ExtendsBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('names the base project', () => {
    useFileStore.setState({ extendsBase: 'core' });
    render(<ExtendsBanner />);
    expect(screen.getByRole('status').textContent).toBe(
      'This project extends core. The combined view arrives in a later release.',
    );
  });
});
