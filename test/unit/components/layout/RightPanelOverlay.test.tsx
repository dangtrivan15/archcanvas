import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useUiStore } from '@/store/uiStore';
import { RightPanelOverlay } from '@/components/layout/RightPanel';
import { OVERLAY_SLIDE_EASING, OVERLAY_SLIDE_MS, noteCanvasPointer, overlayPassThroughMs } from '@/lib/overlayTiming';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
let canvas: HTMLElement;
beforeEach(() => {
  session = createTestSession();
});

const overlay = () => screen.queryByTestId('details-overlay');
const settling = () => overlay()?.hasAttribute('data-settling');
const select = (...ids: string[]) =>
  act(() => session.canvas.setState({ selectedNodeIds: new Set(ids), selectedEdgeKeys: new Set() }));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  const root = {
    filePath: 'archcanvas/main.yaml',
    data: { nodes: [{ id: 'q', ref: 'q.yaml' }, { id: 'r', ref: 'r.yaml' }] },
  };
  session.file.setState({
    project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[root.filePath, root]]), errors: [] } as never,
    dirtyCanvases: new Set(),
  });
  session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY } as never);
  useUiStore.setState({
    rightPanelOverlay: true,
    rightOverlayOpen: false,
    rightPanelCollapsed: false,
    rightPanelMode: 'details',
    focusMode: false,
  });
  session.canvas.setState({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
  renderInSession(
    <>
      <RightPanelOverlay />
    </>, session
  );
  canvas = document.createElement('div');
  canvas.tabIndex = -1;
  document.body.appendChild(canvas);
  session.view.canvasElement = canvas;
});

afterEach(() => {
  canvas.remove();
  vi.useRealTimers();
});

describe('the details panel over the canvas', () => {
  it('slides in over the slide time, on the slide curve', () => {
    select('q');
    const style = overlay()!.style;
    expect(style.animationDuration).toBe(`${OVERLAY_SLIDE_MS}ms`);
    expect(style.animationTimingFunction).toBe(OVERLAY_SLIDE_EASING);
  });

  for (const pointer of ['touch', 'mouse']) {
    it(`opened by a ${pointer}, passes input through until the second half of a double ${pointer === 'touch' ? 'tap' : 'click'} has had its time`, () => {
      noteCanvasPointer(pointer);
      select('q');
      expect(settling()).toBe(true);
      wait(overlayPassThroughMs(pointer) - 1);
      expect(settling()).toBe(true);
      wait(1);
      expect(settling()).toBe(false);
    });
  }

  it('passes input through afresh each time it opens', () => {
    noteCanvasPointer('touch');
    select('q');
    wait(overlayPassThroughMs());
    expect(settling()).toBe(false);
    // Another node while open: the panel is already there, and keeps taking input.
    select('r');
    expect(settling()).toBe(false);

    act(() => useUiStore.getState().setRightOverlayOpen(false));
    act(() => useUiStore.getState().setRightOverlayOpen(true));
    expect(settling()).toBe(true);
    wait(overlayPassThroughMs());
    expect(settling()).toBe(false);
  });

  it('closed with its button, hands focus to the canvas and keeps the selection', () => {
    select('q');
    wait(overlayPassThroughMs());
    const close = screen.getByRole('button', { name: 'Close details' });
    close.focus();
    fireEvent.click(close);
    expect(overlay()).toBeNull();
    expect(document.activeElement).toBe(canvas);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['q']);
  });

  it('hands focus to its own session’s canvas, whatever else on the page is called the canvas', () => {
    const other = document.createElement('div');
    other.dataset.testid = 'main-canvas';
    other.tabIndex = -1;
    document.body.prepend(other);
    select('q');
    const close = screen.getByRole('button', { name: 'Close details' });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(canvas);
    other.remove();
  });

  it('closes on Escape, hands focus to the canvas and keeps the selection', () => {
    select('q');
    const close = screen.getByRole('button', { name: 'Close details' });
    close.focus();
    const key = fireEvent.keyDown(close, { key: 'Escape' });
    expect(key).toBe(false); // handled: the canvas's own Escape doesn't also clear the selection
    expect(overlay()).toBeNull();
    expect(document.activeElement).toBe(canvas);
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['q']);
  });

  it('leaves an Escape that something in it already handled', () => {
    select('q');
    const close = screen.getByRole('button', { name: 'Close details' });
    close.addEventListener('keydown', (e) => e.preventDefault());
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(overlay()).not.toBeNull();
  });

  it('stays closed in focus mode when something is selected', () => {
    act(() => useUiStore.setState({ focusMode: true }));
    select('q');
    expect(overlay()).toBeNull();
  });
});
