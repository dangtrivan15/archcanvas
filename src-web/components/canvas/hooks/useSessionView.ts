import { useEffect, type RefObject } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { useSession, type SessionView } from '@/session';

// Outside the hook: the session's view is a plain object that the Canvas fills in, which the
// React lint rules read as a hook mutating its own input.
function setView(view: SessionView, reactFlow: ReactFlowInstance | null, element: HTMLElement | null): void {
  view.reactFlow = reactFlow;
  view.canvasElement = element;
}

/**
 * Registers the mounted canvas on its session, so code outside React (node creation, drops,
 * reveal, export) finds the viewport of the project it acts on. Cleared on unmount: a stale
 * instance would answer for a canvas that is gone.
 */
export function useSessionView(
  reactFlow: ReactFlowInstance,
  elementRef: RefObject<HTMLElement | null>,
): void {
  const session = useSession();
  useEffect(() => {
    setView(session.view, reactFlow, elementRef.current);
    return () => setView(session.view, null, null);
  }, [session, reactFlow, elementRef]);
}
