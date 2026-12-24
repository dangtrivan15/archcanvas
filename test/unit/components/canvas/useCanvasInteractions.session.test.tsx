import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Session } from '@/session';
import { useCanvasInteractions } from '@/components/canvas/hooks/useCanvasInteractions';
import { createTestSession, wrapperFor } from '../../../helpers/session';

const select = (s: Session, ...ids: string[]) =>
  s.canvas.setState({ selectedNodeIds: new Set(ids), selectedEdgeKeys: new Set() });

describe('useCanvasInteractions acts on the session in context', () => {
  it('a pane click clears the provider session selection, not the other one', () => {
    const a = createTestSession();
    const b = createTestSession();
    select(a, 'x');
    select(b, 'y');

    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(b) });
    result.current.onPaneClick();

    expect(b.canvas.getState().selectedNodeIds.size).toBe(0);
    expect([...a.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('selecting a node by click goes to the provider session', () => {
    const a = createTestSession();
    const b = createTestSession();
    select(a, 'x');
    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(b) });
    result.current.onNodeClick({ shiftKey: false, metaKey: false, ctrlKey: false } as React.MouseEvent, { id: 'n', position: { x: 0, y: 0 }, data: {} } as never);
    expect([...b.canvas.getState().selectedNodeIds]).toEqual(['n']);
    expect([...a.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('the same callback acts on the new session after the provider swaps it', () => {
    const b = createTestSession();
    const c = createTestSession();
    select(b, 'y');
    select(c, 'z');
    let current = b;
    const { result, rerender } = renderHook(() => useCanvasInteractions(), {
      wrapper: ({ children }) => wrapperFor(current)({ children }),
    });
    current = c;
    rerender();
    result.current.onPaneClick();

    expect(c.canvas.getState().selectedNodeIds.size).toBe(0);
    expect([...b.canvas.getState().selectedNodeIds]).toEqual(['y']);
  });
});
