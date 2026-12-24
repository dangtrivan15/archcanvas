import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import { websiteGuest } from '@/guest';
import { mountEmbedGuest } from '../../helpers/guest';
import { useUiStore, _resetPanelRefs, watchBoxWidth, OVERLAY_BREAKPOINT_PX } from '@/store/uiStore';

/** A panel handle that records what it was asked to do. */
function mockPanel(collapsed: boolean) {
  let folded = collapsed;
  const calls: string[] = [];
  const handle: PanelImperativeHandle = {
    collapse: () => { calls.push('collapse'); folded = true; },
    expand: () => { calls.push('expand'); folded = false; },
    getSize: () => ({ asPercentage: folded ? 0 : 20, inPixels: folded ? 0 : 300 }),
    isCollapsed: () => folded,
    resize: () => { calls.push('resize'); },
  };
  return { ref: { current: handle }, calls };
}

const resizeTo = (width: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.dispatchEvent(new Event('resize'));
};

describe('uiStore overlay mode', () => {
  let unwatch: (() => void) | null = null;

  beforeEach(() => {
    _resetPanelRefs();
    useUiStore.setState({
      leftPanelCollapsed: false,
      rightPanelCollapsed: false,
      rightPanelOverlay: false,
      rightOverlayOpen: false,
      focusMode: false,
      preFocusPanelState: null,
    });
  });

  afterEach(() => {
    unwatch?.();
    unwatch = null;
    vi.unstubAllGlobals();
  });

  it('follows the window width across 1100px', () => {
    expect(OVERLAY_BREAKPOINT_PX).toBe(1100);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 834 });
    unwatch = watchBoxWidth(websiteGuest());
    expect(useUiStore.getState().rightPanelOverlay).toBe(true);
    resizeTo(1100);
    expect(useUiStore.getState().rightPanelOverlay).toBe(false);
    resizeTo(1099);
    expect(useUiStore.getState().rightPanelOverlay).toBe(true);
  });

  it('in an embed, follows the box width and not the window width', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { observers.push(cb); }
      observe() {}
      disconnect() {}
    });
    const { guest, box } = mountEmbedGuest();
    let width = 800;
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: 600 }) as DOMRect;
    unwatch = watchBoxWidth(guest);
    expect(useUiStore.getState().rightPanelOverlay).toBe(true);
    useUiStore.getState().openRightPanel();
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);
    width = 1200;
    observers.forEach((cb) => cb());
    expect(useUiStore.getState().rightPanelOverlay).toBe(false);
    expect(useUiStore.getState().rightOverlayOpen).toBe(false);
    width = 1000;
    observers.forEach((cb) => cb());
    expect(useUiStore.getState().rightPanelOverlay).toBe(true);
    expect(window.innerWidth).toBe(1400);
  });

  it('forgets, at each crossing, that the panel was open over the canvas', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 834 });
    unwatch = watchBoxWidth(websiteGuest());
    useUiStore.getState().openRightPanel();
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);
    resizeTo(1024);
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);
    resizeTo(1194);
    expect(useUiStore.getState().rightOverlayOpen).toBe(false);
  });

  it('opens and closes the details panel over the canvas, leaving the fold beside it as the user left it', () => {
    const right = mockPanel(true);
    useUiStore.getState().setRightPanelRef(right.ref);
    useUiStore.setState({ rightPanelOverlay: true, rightPanelCollapsed: true });

    useUiStore.getState().openRightPanel();
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);
    useUiStore.getState().toggleRightPanel();
    expect(useUiStore.getState().rightOverlayOpen).toBe(false);
    useUiStore.getState().toggleRightPanel();
    expect(useUiStore.getState().rightOverlayOpen).toBe(true);

    expect(right.calls).toEqual([]);
    expect(useUiStore.getState().rightPanelCollapsed).toBe(true);
  });

  it('folds again, across the breakpoint, the panels the user folded', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 834 });
    unwatch = watchBoxWidth(websiteGuest());
    // The group laid both panels out from their default sizes: unfolded.
    const left = mockPanel(false);
    const right = mockPanel(false);
    useUiStore.getState().setLeftPanelRef(left.ref);
    useUiStore.getState().setRightPanelRef(right.ref);
    useUiStore.setState({ leftPanelCollapsed: true, rightPanelCollapsed: true });

    resizeTo(1194);
    expect(left.calls).toEqual(['collapse']);
    expect(right.calls).toEqual(['collapse']);
  });

  it('unfolds the details panel the user unfolded, and leaves the panels alone on either side of the breakpoint', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 834 });
    unwatch = watchBoxWidth(websiteGuest());
    const left = mockPanel(false);
    const right = mockPanel(true);
    useUiStore.getState().setLeftPanelRef(left.ref);
    useUiStore.getState().setRightPanelRef(right.ref);

    resizeTo(1024);
    expect([left.calls, right.calls]).toEqual([[], []]);
    resizeTo(1366);
    expect([left.calls, right.calls]).toEqual([[], ['expand']]);
    resizeTo(1920);
    expect([left.calls, right.calls]).toEqual([[], ['expand']]);
  });

  it('focus mode puts the details panel away, and keeps its fold beside the canvas', () => {
    const left = mockPanel(false);
    useUiStore.getState().setLeftPanelRef(left.ref);
    useUiStore.setState({ rightPanelOverlay: true, rightOverlayOpen: true, rightPanelCollapsed: true });

    useUiStore.getState().toggleFocusMode();
    expect(useUiStore.getState().rightOverlayOpen).toBe(false);
    useUiStore.getState().toggleFocusMode();
    expect(useUiStore.getState().rightPanelCollapsed).toBe(true);
    expect(useUiStore.getState().leftPanelCollapsed).toBe(false);
  });
});
