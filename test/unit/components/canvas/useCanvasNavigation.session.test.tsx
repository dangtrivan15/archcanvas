import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Session } from '@/session';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { createTestSession, wrapperFor } from '../../../helpers/session';

const reactFlow = vi.hoisted(() => ({
  getViewport: vi.fn(),
  setViewport: vi.fn(),
  fitView: vi.fn(),
}));
vi.mock('@xyflow/react', () => ({ useReactFlow: () => reactFlow }));

import { useCanvasNavigation } from '@/components/canvas/hooks/useCanvasNavigation';

const inSvc = (s: Session) =>
  s.navigation.setState({
    currentCanvasId: 'svc',
    breadcrumb: [
      { canvasId: ROOT_CANVAS_KEY, displayName: 'Root' },
      { canvasId: 'svc', displayName: 'Svc' },
    ],
    parentCanvasId: ROOT_CANVAS_KEY,
    parentEdges: [],
    savedViewports: {},
  });

describe('useCanvasNavigation acts on the session in context', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reactFlow.getViewport.mockReset().mockReturnValue({ x: 0, y: 0, zoom: 1 });
    reactFlow.setViewport.mockReset().mockResolvedValue(true);
    reactFlow.fitView.mockReset().mockResolvedValue(true);
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it('going to the root moves the provider session, not the other one', () => {
    const a = createTestSession();
    const b = createTestSession();
    inSvc(a);
    inSvc(b);
    a.view.framedCanvasId = 'svc';
    b.view.framedCanvasId = 'svc';

    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(b) });
    result.current.goToRoot();
    vi.runAllTimers();

    expect(b.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(b.navigation.getState().savedViewports.svc).toBeDefined();
    expect(a.navigation.getState().currentCanvasId).toBe('svc');
    expect(a.navigation.getState().savedViewports).toEqual({});
  });
});
