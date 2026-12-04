import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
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
  const chooseFolder = vi.fn();
  const allowAccess = vi.fn();
  const setBase = (s: Record<string, unknown>) =>
    useBaseStore.setState({ baseName: 'core', declaredPath: '../core', message: undefined, chooseFolder, allowAccess, ...s });

  beforeEach(() => {
    chooseFolder.mockReset();
    allowAccess.mockReset();
    useFileStore.setState({ extendsBase: undefined });
    useBaseStore.setState({ status: 'idle', baseName: undefined, declaredPath: undefined, message: undefined });
  });

  it('renders nothing for a plain project', () => {
    render(<ExtendsBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('each status renders its line and button', () => {
    useFileStore.setState({ extendsBase: 'core' });
    const { rerender } = render(<ExtendsBanner />);

    act(() => setBase({ status: 'loading' }));
    expect(screen.getByRole('status').textContent).toBe('Loading core\u2026');
    expect(screen.queryByRole('button')).toBeNull();

    act(() => setBase({ status: 'needs-folder' }));
    expect(screen.getByRole('status').textContent).toBe(
      'This project extends core at ../core. Choose that folder to see the combined view.Choose folder',
    );
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeTruthy();
    expect(screen.getByRole('status').querySelector('code')?.textContent).toBe('../core');
    expect(screen.getByRole('status').querySelector('em')?.textContent).toBe('core');

    act(() => setBase({ status: 'needs-permission' }));
    expect(screen.getByRole('status').textContent).toBe(
      'Allow access to core (../core) to see the combined view.Allow access',
    );
    expect(screen.getByRole('button', { name: 'Allow access' })).toBeTruthy();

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

  it('Choose folder calls chooseFolder, Allow access calls allowAccess', () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({ status: 'needs-folder' });
    render(<ExtendsBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    expect(chooseFolder).toHaveBeenCalledWith('core');
    act(() => setBase({ status: 'needs-permission' }));
    fireEvent.click(screen.getByRole('button', { name: 'Allow access' }));
    expect(allowAccess).toHaveBeenCalledWith('core');
  });

  it('a wrong folder shows the inline error and stays needs-folder', async () => {
    useFileStore.setState({ extendsBase: 'core' });
    setBase({
      status: 'needs-folder',
      chooseFolder: vi.fn(async () => {
        useBaseStore.setState({ message: 'That folder is not an ArchCanvas project: missing' });
      }),
    });
    render(<ExtendsBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('That folder is not an ArchCanvas project: missing'));
    expect(useBaseStore.getState().status).toBe('needs-folder');
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeTruthy();
  });
});
