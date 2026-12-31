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
import { revealStep } from '@/lib/revealStep';
import { revealNode } from '@/lib/revealNode';
import type { DiffStep } from '@/core/diff/steps';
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
    // `svc` is on screen and its arrival fit has run: the view a navigation saves is its view.
    session.view.framedCanvasId = 'svc';
  });

  afterEach(() => {
    vi.runAllTimers(); // releases the lock before the session goes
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
    session.view.framedCanvasId = 'svc';
  });

  afterEach(() => {
    vi.runAllTimers(); // releases the lock before the session goes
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
    vi.runAllTimers(); // releases the lock before the session goes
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

describe('useCanvasNavigation — walk steps and reveals share the lock', () => {
  /** The view on screen once the canvas arrived at has been framed. */
  const ARRIVED = { x: 30, y: 40, zoom: 1.2 };
  const svcStep: DiffStep = { kind: 'node', canvasId: 'svc', path: ['svc'], nodeId: 'n0', status: 'modified', subsystem: false, properties: [] };
  const nav = () => session.navigation.getState();

  beforeEach(() => {
    vi.useFakeTimers();
    reactFlow.getViewport.mockReset().mockReturnValue(LEFT);
    reactFlow.setViewport.mockReset().mockResolvedValue(true);
    reactFlow.fitView.mockReset().mockResolvedValue(true);
    setProject(2);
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
    session.view.framedCanvasId = 'svc';
    // What a walk step and a reveal reach the canvas through: the instance the hook has too.
    session.view.reactFlow = reactFlow as never;
  });

  afterEach(() => {
    vi.runAllTimers(); // releases the lock before the session goes
    vi.useRealTimers();
    session.file.setState({ project: null });
  });

  it('a walk step chosen during a breadcrumb jump waits for it, then opens its own canvas, saving nothing for the canvas the jump only just reached', () => {
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    result.current.goToBreadcrumb(0);
    vi.advanceTimersByTime(100);
    // On `svc`, the canvas the jump is leaving: it would be lost once the jump switches.
    revealStep(session, svcStep);
    expect(session.view.focus).toBeNull();

    vi.advanceTimersByTime(200);
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    // The root arrives and is framed, as the canvas does a frame or so after the switch.
    session.view.framedCanvasId = ROOT_CANVAS_KEY;
    reactFlow.getViewport.mockReturnValue(ARRIVED);

    // The jump's hold ends once its arrival tween has run, 600 ms in: the step runs then.
    vi.advanceTimersByTime(300);
    expect(nav().currentCanvasId).toBe('svc');
    expect(nav().savedViewports.svc).toEqual(LEFT);
    // The view the root has is the jump's own, maybe still settling: no view to come back to.
    expect(nav().savedViewports[ROOT_CANVAS_KEY]).toBeUndefined();
    expect(session.view.focus?.canvasId).toBe('svc');
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['n0']);
  });

  it("a breadcrumb jump during a walk step's canvas change is ignored, as one during a dive is", () => {
    nav().goToRoot();
    session.view.framedCanvasId = ROOT_CANVAS_KEY;
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    revealStep(session, svcStep);
    expect(nav().currentCanvasId).toBe('svc');

    result.current.goToBreadcrumb(0);
    vi.runAllTimers();
    expect(nav().currentCanvasId).toBe('svc');
  });

  it("the Validation panel's reveal on another canvas saves the view it leaves, and a dive during its change is ignored", () => {
    const { result } = renderHook(() => useCanvasNavigation(), { wrapper: wrapperFor(session) });
    revealNode(session, ROOT_CANVAS_KEY, 'api');
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    expect(nav().savedViewports.svc).toEqual(LEFT);

    result.current.diveIn('svc');
    vi.runAllTimers();
    expect(nav().currentCanvasId).toBe(ROOT_CANVAS_KEY);
  });
});
