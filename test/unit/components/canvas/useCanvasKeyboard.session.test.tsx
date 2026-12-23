import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { createSession, defaultSession } from '@/session';
import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
import { wrapperFor } from '../../../helpers/session';

afterEach(cleanup);

describe('useCanvasKeyboard acts on the session in context', () => {
  it('Ctrl+Z undoes in the provider session, not the default one', () => {
    const a = defaultSession();
    const b = createSession();
    const undoA = vi.fn();
    const undoB = vi.fn();
    a.history.setState({ undo: undoA } as never);
    b.history.setState({ undo: undoB } as never);

    renderHook(() => useCanvasKeyboard(), { wrapper: wrapperFor(b) });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));

    expect(undoB).toHaveBeenCalledTimes(1);
    expect(undoA).not.toHaveBeenCalled();
  });
});
