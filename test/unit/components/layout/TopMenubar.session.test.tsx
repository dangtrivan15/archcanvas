import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, cleanup, fireEvent } from '@testing-library/react';
import { createSession, defaultSession, type Session } from '@/session';
import { TopMenubar } from '@/components/layout/TopMenubar';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { renderInSession } from '../../../helpers/session';

describe('TopMenubar acts on the session in context', () => {
  let a: Session;
  let b: Session;
  const spies = () => ({
    undoA: vi.fn(), undoB: vi.fn(), saveA: vi.fn(), saveB: vi.fn(), delA: vi.fn(), delB: vi.fn(),
  });
  let s: ReturnType<typeof spies>;

  beforeEach(() => {
    a = defaultSession();
    b = createSession();
    s = spies();
    a.file.setState({ source: memorySource(new InMemoryFileSystem('alpha')), save: s.saveA } as never);
    b.file.setState({ source: memorySource(new InMemoryFileSystem('beta')), save: s.saveB } as never);
    a.history.setState({ undo: s.undoA } as never);
    b.history.setState({ undo: s.undoB } as never);
    a.canvas.setState({ deleteSelection: s.delA } as never);
    b.canvas.setState({ deleteSelection: s.delB } as never);
    a.navigation.setState({ currentCanvasId: 'alpha-canvas' } as never);
    b.navigation.setState({ currentCanvasId: 'beta-canvas' } as never);
  });
  afterEach(() => {
    cleanup();
    a.file.setState({ source: null });
    a.navigation.setState({ currentCanvasId: '__root__' } as never);
  });

  function open(name: string) {
    renderInSession(<TopMenubar />, b);
    fireEvent.keyDown(screen.getByRole('menuitem', { name }), { key: 'Enter' });
  }

  it('Undo acts on the provider session', () => {
    open('Edit');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Undo/ }));
    expect(s.undoB).toHaveBeenCalledTimes(1);
    expect(s.undoA).not.toHaveBeenCalled();
  });

  it('Delete removes the selection on the provider session\'s current canvas', () => {
    open('Edit');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Delete/ }));
    expect(s.delB).toHaveBeenCalledWith('beta-canvas');
    expect(s.delA).not.toHaveBeenCalled();
  });

  it('Save saves the provider session', () => {
    open('File');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Save/ }));
    expect(s.saveB).toHaveBeenCalledTimes(1);
    expect(s.saveA).not.toHaveBeenCalled();
  });
});
