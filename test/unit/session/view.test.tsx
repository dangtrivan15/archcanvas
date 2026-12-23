import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createRef, type ReactNode, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { createSession, SessionProvider, type Session } from '@/session';
import { useSessionView } from '@/components/canvas/hooks/useSessionView';

const flow = (): ReactFlowInstance => ({}) as ReactFlowInstance;
const elementRef = (): RefObject<HTMLElement | null> => {
  const ref = createRef<HTMLElement | null>() as { current: HTMLElement | null };
  ref.current = document.createElement('div');
  return ref;
};

function wrapperFor(session: Session) {
  return ({ children }: { children: ReactNode }) => <SessionProvider session={session}>{children}</SessionProvider>;
}

describe('session view', () => {
  it('is empty on a new session', () => {
    const session = createSession();
    expect(session.view.reactFlow).toBeNull();
    expect(session.view.canvasElement).toBeNull();
  });

  it('is registered while the canvas is mounted and cleared on unmount', () => {
    const session = createSession();
    const rf = flow();
    const ref = elementRef();
    const { unmount } = renderHook(() => useSessionView(rf, ref), { wrapper: wrapperFor(session) });
    expect(session.view.reactFlow).toBe(rf);
    expect(session.view.canvasElement).toBe(ref.current);

    unmount();
    expect(session.view.reactFlow).toBeNull();
    expect(session.view.canvasElement).toBeNull();
  });

  it('is cleared by dispose', () => {
    const session = createSession();
    renderHook(() => useSessionView(flow(), elementRef()), { wrapper: wrapperFor(session) });
    expect(session.view.reactFlow).not.toBeNull();

    session.dispose();
    expect(session.view.reactFlow).toBeNull();
    expect(session.view.canvasElement).toBeNull();
  });

  it('moves to the session of the provider it is rendered under, and clears the first', () => {
    const first = createSession();
    const second = createSession();
    let current = first;
    const rf = flow();
    const ref = elementRef();
    const { rerender } = renderHook(() => useSessionView(rf, ref), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SessionProvider session={current}>{children}</SessionProvider>
      ),
    });
    expect(first.view.reactFlow).toBe(rf);
    expect(second.view.reactFlow).toBeNull();

    current = second;
    rerender();
    expect(second.view.reactFlow).toBe(rf);
    expect(second.view.canvasElement).toBe(ref.current);
    expect(first.view.reactFlow).toBeNull();
    expect(first.view.canvasElement).toBeNull();
  });
});
