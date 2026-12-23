import { useCallback, useEffect, useRef } from 'react';
import { useSession } from '@/session';
import { shouldRefitForLateTypes } from '../autoFitAction';

/**
 * Opening a project stops waiting for its own types after a limit, so a canvas can be drawn and
 * framed with built-in sizes before they arrive. When they do, `refit` runs once, unless the
 * person has moved the viewport or entered another canvas since the canvas was drawn.
 *
 * `onMoveStart` goes to ReactFlow: a move that comes with a pointer, wheel or touch event is the
 * person's, and a fit has none. `touched` is for the controls that move the viewport themselves.
 */
export function useLateTypesRefit(refit: () => void) {
  const session = useSession();
  const touchedRef = useRef(false);
  const statusRef = useRef(session.types.getState().status);

  useEffect(() => {
    const seen = (status: typeof statusRef.current) => {
      if (shouldRefitForLateTypes(statusRef.current, status, touchedRef.current)) refit();
      statusRef.current = status;
    };
    // The types may have arrived between the first draw and this subscription.
    seen(session.types.getState().status);
    const unsubRegistry = session.types.subscribe((s) => seen(s.status));
    const unsubNavigation = session.navigation.subscribe((s, p) => {
      if (s.currentCanvasId !== p.currentCanvasId) touchedRef.current = true;
    });
    return () => {
      unsubRegistry();
      unsubNavigation();
    };
  }, [refit, session]);

  const onMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    if (event) touchedRef.current = true;
  }, []);
  const touched = useCallback(() => {
    touchedRef.current = true;
  }, []);

  return { onMoveStart, touched };
}
