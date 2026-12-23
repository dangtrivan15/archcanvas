import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { ROOT_CANVAS_KEY, type ResolvedProject } from '@/storage/fileResolver';

const reactFlow = vi.hoisted(() => ({
  getViewport: vi.fn(),
  setViewport: vi.fn(),
  fitView: vi.fn(),
}));
vi.mock('@xyflow/react', () => ({ useReactFlow: () => reactFlow }));

import { useCanvasNavigation } from '@/components/canvas/hooks/useCanvasNavigation';
import { createTestSession, wrapperFor } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const service = (id: string) => ({ id, type: 'compute/service' });

/** The project navigation reads: the root holds `api` and a ref to `svc`, which holds `svcNodes` nodes. */
function setProject(svcNodes: number, extendsName?: string) {
  const canvases = new Map([
    [ROOT_CANVAS_KEY, { filePath: 'archcanvas/main.yaml', data: { nodes: [service('api'), { id: 'svc', ref: 'svc.yaml' }] } }],
    ['svc', { filePath: 'archcanvas/svc.yaml', data: { nodes: Array.from({ length: svcNodes }, (_, i) => service(`n${i}`)) } }],
  ]);
  session.file.setState({ project: { canvases, extends: extendsName } as unknown as ResolvedProject });
}

const LEFT = { x: 10, y: 20, zoom: 1 };      // the view when navigation starts
const MID_TWEEN = { x: 3, y: 4, zoom: 0.7 }; // a frame while a tween is still running

describe('useCanvasNavigation — one navigation at a time', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reactFlow.getViewport.mockReset().mockReturnValue(LEFT);
    reactFlow.setViewport.mockReset().mockResolvedValue(true);
    reactFlow.fitView.mockReset().mockResolvedValue(true);
    session.navigation.setState({
      currentCanvasId: 'svc',
      breadcrumb: [
        { canvasId: ROOT_CANVAS_KEY, displayName: 'Root' },
        { canvasId: 'svc', displayName: 'Svc' },
      ],
      parentCanvasId: ROOT_CANVAS_KEY,
      parentEdges: [],
      savedViewports: {},
    });
  });

  afterEach(() => {
    vi.runAllTimers(); // releases the shared lock before the next test
    vi.useRealTimers();
  });

  it('a second go-up during the zoom-out keeps the saved view of the canvas being left', () => {
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goUp();
    reactFlow.getViewport.mockReturnValue(MID_TWEEN);
    vi.advanceTimersByTime(100);
    result.current.goUp();
    vi.runAllTimers();
    expect(session.navigation.getState().savedViewports.svc).toEqual(LEFT);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });

  it('a navigation started while the arrival view is still settling is ignored', () => {
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goUp();
    vi.advanceTimersByTime(400); // switched at 300 ms; the restore tween runs until 600 ms
    reactFlow.getViewport.mockReturnValue(MID_TWEEN);
    result.current.diveIn('svc', { x: 100, y: 100 });
    vi.runAllTimers();
    expect(session.navigation.getState().savedViewports[ROOT_CANVAS_KEY]).toBeUndefined();
  });

  it('the breadcrumb and the canvas share one lock', () => {
    const canvas = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    const breadcrumb = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    canvas.result.current.goUp();
    reactFlow.getViewport.mockReturnValue(MID_TWEEN);
    vi.advanceTimersByTime(100);
    breadcrumb.result.current.goToBreadcrumb(0);
    vi.runAllTimers();
    expect(session.navigation.getState().savedViewports.svc).toEqual(LEFT);
  });

  it('navigates again once the arrival tween has finished', () => {
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goUp();
    vi.advanceTimersByTime(600);
    session.navigation.setState({
      currentCanvasId: 'svc',
      breadcrumb: [
        { canvasId: ROOT_CANVAS_KEY, displayName: 'Root' },
        { canvasId: 'svc', displayName: 'Svc' },
      ],
    });
    reactFlow.getViewport.mockReturnValue(MID_TWEEN);
    result.current.goUp();
    vi.runAllTimers();
    expect(session.navigation.getState().savedViewports.svc).toEqual(MID_TWEEN);
  });
});

function stubReducedMotion(reduce: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({ matches: query === '(prefers-reduced-motion: reduce)' ? reduce : false, media: query,
         onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
         addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() }) as unknown as MediaQueryList,
  );
}

describe('useCanvasNavigation — reduced motion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reactFlow.getViewport.mockReset().mockReturnValue(LEFT);
    reactFlow.setViewport.mockReset().mockResolvedValue(true);
    reactFlow.fitView.mockReset().mockResolvedValue(true);
    session.navigation.setState({
      currentCanvasId: 'svc',
      breadcrumb: [
        { canvasId: ROOT_CANVAS_KEY, displayName: 'Root' },
        { canvasId: 'svc', displayName: 'Svc' },
      ],
      parentCanvasId: ROOT_CANVAS_KEY,
      parentEdges: [],
      savedViewports: {},
    });
  });

  afterEach(() => {
    vi.runAllTimers(); // releases the shared lock before the next test
    vi.useRealTimers();
    vi.restoreAllMocks();
    session.file.setState({ project: null });
  });

  it('goes up on the next tick, with no zoom-out and an instant fit', () => {
    stubReducedMotion(true);
    setProject(0);
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goUp();
    expect(reactFlow.setViewport).not.toHaveBeenCalled(); // no transitional zoom
    vi.advanceTimersByTime(0);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(reactFlow.fitView).toHaveBeenCalledWith({ duration: 0 });
    expect(session.navigation.getState().savedViewports.svc).toEqual(LEFT);
  });

  it('double-click dive-in does not zoom toward the node', () => {
    stubReducedMotion(true);
    session.navigation.setState({
      currentCanvasId: ROOT_CANVAS_KEY,
      breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }],
      parentCanvasId: null,
    });
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.diveIn('svc', { x: 100, y: 100 });
    expect(reactFlow.setViewport).not.toHaveBeenCalled();
  });

  it('accepts the next navigation right after the switch', () => {
    stubReducedMotion(true);
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goUp();
    vi.advanceTimersByTime(0); // switch
    vi.advanceTimersByTime(1); // lock released (fake timers run a 0 ms timer set inside another timer 1 ms later)
    session.navigation.setState({
      currentCanvasId: 'svc',
      breadcrumb: [
        { canvasId: ROOT_CANVAS_KEY, displayName: 'Root' },
        { canvasId: 'svc', displayName: 'Svc' },
      ],
    });
    result.current.goUp();
    vi.advanceTimersByTime(0);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });

  it('keeps the 300 ms zoom when motion is allowed', () => {
    stubReducedMotion(false);
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goUp();
    expect(reactFlow.setViewport).toHaveBeenCalledWith({ x: 0, y: 0, zoom: 0.5 }, { duration: 300 });
    vi.advanceTimersByTime(299);
    expect(session.navigation.getState().currentCanvasId).toBe('svc');
    vi.advanceTimersByTime(1);
    expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });
});

describe('useCanvasNavigation — the view on arrival', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reactFlow.getViewport.mockReset().mockReturnValue(LEFT);
    reactFlow.setViewport.mockReset().mockResolvedValue(true);
    reactFlow.fitView.mockReset().mockResolvedValue(true);
    session.navigation.setState({
      currentCanvasId: ROOT_CANVAS_KEY,
      breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }],
      parentCanvasId: null,
      parentEdges: [],
      savedViewports: {},
    });
  });

  afterEach(() => {
    vi.runAllTimers(); // releases the shared lock before the next test
    vi.useRealTimers();
    session.file.setState({ project: null });
    session.base.setState({ status: 'idle' });
  });

  const diveIntoSvc = () => {
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.diveIn('svc');
    vi.runAllTimers();
    expect(session.navigation.getState().currentCanvasId).toBe('svc');
  };

  it('frames a subsystem with nodes on a first visit', () => {
    setProject(2);
    diveIntoSvc();
    expect(reactFlow.fitView).toHaveBeenCalledWith({ duration: 300 });
    expect(reactFlow.setViewport).not.toHaveBeenCalled();
  });

  it('shows an empty subsystem at the default view and asks for no fit, which would wait for its first node', () => {
    setProject(0);
    diveIntoSvc();
    expect(reactFlow.fitView).not.toHaveBeenCalled();
    expect(reactFlow.setViewport).toHaveBeenCalledWith({ x: 0, y: 0, zoom: 1 }, { duration: 300 });
  });

  it("shows the default view while a pending base may still bring nodes: the canvas's own fit frames them", () => {
    setProject(0, 'app');
    session.base.setState({ status: 'loading' });
    diveIntoSvc();
    expect(reactFlow.fitView).not.toHaveBeenCalled();
    expect(reactFlow.setViewport).toHaveBeenCalledWith({ x: 0, y: 0, zoom: 1 }, { duration: 300 });
  });

  it('restores the view saved for an empty subsystem', () => {
    setProject(0);
    const saved = { x: 7, y: 8, zoom: 0.6 };
    session.navigation.getState().saveViewport('svc', saved);
    diveIntoSvc();
    expect(reactFlow.fitView).not.toHaveBeenCalled();
    expect(reactFlow.setViewport).toHaveBeenCalledWith(saved, { duration: 300 });
  });
});
