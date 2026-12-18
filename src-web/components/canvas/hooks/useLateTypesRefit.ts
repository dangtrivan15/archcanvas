import { useCallback, useEffect, useRef } from 'react';
import { useRegistryStore } from '@/store/registryStore';
import { useNavigationStore } from '@/store/navigationStore';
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
  const touchedRef = useRef(false);
  const statusRef = useRef(useRegistryStore.getState().status);

  useEffect(() => {
    const seen = (status: typeof statusRef.current) => {
      if (shouldRefitForLateTypes(statusRef.current, status, touchedRef.current)) refit();
      statusRef.current = status;
    };
    // The types may have arrived between the first draw and this subscription.
    seen(useRegistryStore.getState().status);
    const unsubRegistry = useRegistryStore.subscribe((s) => seen(s.status));
    const unsubNavigation = useNavigationStore.subscribe((s, p) => {
      if (s.currentCanvasId !== p.currentCanvasId) touchedRef.current = true;
    });
    return () => {
      unsubRegistry();
      unsubNavigation();
    };
  }, [refit]);

  const onMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    if (event) touchedRef.current = true;
  }, []);
  const touched = useCallback(() => {
    touchedRef.current = true;
  }, []);

  return { onMoveStart, touched };
}
