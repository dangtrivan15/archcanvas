import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { DiskChangeBanner } from '@/components/layout/DiskChangeBanner';
import { type DiskConflict } from '@/store/diskSyncStore';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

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

const CURRENT = '__root__';

function conflict(over: Partial<DiskConflict> = {}): DiskConflict {
  return {
    canvasId: CURRENT,
    filePath: 'archcanvas/main.yaml',
    kind: 'changed',
    origin: 'watch',
    disk: { content: 'x', hash: 'h' },
    ...over,
  };
}

function setConflict(c: DiskConflict) {
  session.diskSync.setState({ conflicts: new Map([[c.canvasId, c]]), readOnly: new Map() });
}

describe('DiskChangeBanner', () => {
  const actions = {
    keepMine: vi.fn(),
    loadFromDisk: vi.fn(),
    compare: vi.fn(),
    overwrite: vi.fn(),
  };

  beforeEach(() => {
    Object.values(actions).forEach((a) => a.mockReset());
    // The banner chains .catch on these, as on the store's.
    actions.loadFromDisk.mockResolvedValue(undefined);
    actions.overwrite.mockResolvedValue(undefined);
    session.navigation.setState({ currentCanvasId: CURRENT });
    session.diskSync.setState({ conflicts: new Map(), readOnly: new Map(), ...actions });
  });

  it('renders nothing without a conflict or read-only state', () => {
    const { container } = renderInSession(<DiskChangeBanner />, session);
    expect(container.innerHTML).toBe('');
  });

  it('watch conflict shows Keep mine, Load from disk, Compare', () => {
    setConflict(conflict());
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toContain(
      'This file changed on disk, and you have unsaved changes.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load from disk' }));
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(actions.keepMine).toHaveBeenCalledWith(CURRENT);
    expect(actions.loadFromDisk).toHaveBeenCalledWith(CURRENT);
    expect(actions.compare).toHaveBeenCalledWith(CURRENT);
    expect(screen.queryByRole('button', { name: 'Overwrite' })).toBeNull();
  });

  it('save conflict shows Overwrite instead of Keep mine', () => {
    setConflict(conflict({ origin: 'save' }));
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toContain(
      'This file changed on disk since you opened it. Saving would overwrite it.',
    );
    expect(screen.queryByRole('button', { name: 'Keep mine' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }));
    expect(actions.overwrite).toHaveBeenCalledWith(CURRENT);
  });

  it('deleted conflict hides Compare', () => {
    setConflict(conflict({ kind: 'deleted', disk: null }));
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toContain(
      'This file was deleted on disk, and you have unsaved changes.',
    );
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
  });

  it('unlinked conflict shows its own message, Keep mine and Load from disk', () => {
    setConflict(conflict({ kind: 'unlinked' }));
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toContain(
      'This subsystem was removed from its parent on disk, and you have unsaved changes.',
    );
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load from disk' }));
    expect(actions.keepMine).toHaveBeenCalledWith(CURRENT);
    expect(actions.loadFromDisk).toHaveBeenCalledWith(CURRENT);
  });

  it.each([
    ['bad flow sequence', 'bad flow sequence.'],
    ['Unexpected end of input.', 'Unexpected end of input.'],
    ['Is this a canvas?', 'Is this a canvas?'],
  ])('read-only ends the issue message %j as one sentence', (message, sentence) => {
    session.diskSync.setState({
      readOnly: new Map([[CURRENT, { code: 'file-unparseable', severity: 'error', file: 'archcanvas/main.yaml', message }]]),
    });
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toBe(
      `archcanvas/main.yaml cannot be loaded: ${sentence} The canvas is read-only until the file is fixed.`,
    );
  });

  it('read-only shows the issue message and no buttons', () => {
    session.diskSync.setState({
      readOnly: new Map([
        [CURRENT, { code: 'file-unparseable', severity: 'error', file: 'archcanvas/main.yaml', message: 'bad flow sequence' }],
      ]),
    });
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toContain('bad flow sequence');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('a deleted root offers Keep mine but not Load from disk', () => {
    setConflict(conflict({ kind: 'deleted', disk: null }));
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('status').textContent).toContain(
      'This file was deleted on disk, and you have unsaved changes.',
    );
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load from disk' })).toBeNull();
  });

  it('a deleted subsystem still offers Load from disk', () => {
    setConflict(conflict({ canvasId: 'svc', kind: 'deleted', disk: null }));
    session.navigation.setState({ currentCanvasId: 'svc' });
    renderInSession(<DiskChangeBanner />, session);
    expect(screen.getByRole('button', { name: 'Load from disk' })).toBeTruthy();
  });

  it('read-only for a deleted file says it was deleted', () => {
    session.diskSync.setState({
      readOnly: new Map([
        [CURRENT, {
          code: 'ref-load-failed', severity: 'error', file: 'archcanvas/main.yaml',
          target: 'archcanvas/main.yaml', message: 'archcanvas/main.yaml was deleted',
        }],
      ]),
    });
    renderInSession(<DiskChangeBanner />, session);
    const text = screen.getByRole('status').textContent;
    expect(text).toBe('archcanvas/main.yaml was deleted on disk. The canvas is read-only until the file is restored.');
  });

  it('a full-reload conflict explains the reload and offers Keep mine and Load from disk only', () => {
    setConflict(conflict({ fullReload: true }));
    renderInSession(<DiskChangeBanner />, session);
    const text = screen.getByRole('status').textContent;
    expect(text).toContain(
      "This project's extends or projects list changed on disk. Load from disk reloads the whole project and discards unsaved changes.",
    );
    expect(text).not.toContain('you have unsaved changes');
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load from disk' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
  });

  it("only the current canvas's state is shown", () => {
    setConflict(conflict({ canvasId: 'other' }));
    const { container } = renderInSession(<DiskChangeBanner />, session);
    expect(container.innerHTML).toBe('');
  });

  it('shows a failed Load from disk in the banner without an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    actions.loadFromDisk.mockRejectedValue(new Error('disk full'));
    setConflict(conflict());
    renderInSession(<DiskChangeBanner />, session);
    fireEvent.click(screen.getByRole('button', { name: 'Load from disk' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe("Couldn't load from disk: disk full"),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(unhandled).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    expect(screen.queryByRole('alert')).toBeNull();
    process.off('unhandledRejection', unhandled);
    spy.mockRestore();
  });
});
