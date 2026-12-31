import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, type RenderResult } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { ReactNode } from 'react';

// The props the real Canvas hands ReactFlow, so a test can tap a node or an edge through the canvas's own handlers.
const flowProps = vi.hoisted(() => ({ last: undefined as Record<string, unknown> | undefined }));
vi.mock('@xyflow/react', async (importActual) => ({
  ...(await importActual<typeof import('@xyflow/react')>()),
  ReactFlow: (props: Record<string, unknown> & { children?: ReactNode }) => {
    flowProps.last = props;
    return null;
  },
}));

import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useUiStore } from '@/store/uiStore';
import { RightPanelOverlay } from '@/components/layout/RightPanel';
import { Canvas } from '@/components/canvas/Canvas';
import { CanvasKey } from '@/components/canvas/CanvasKey';
import { revealStep } from '@/lib/revealStep';
import { edgeRefKey } from '@/core/graph/engine';
import type { DiffStep } from '@/core/diff/steps';
import type { Edge } from '@/types';
import { OVERLAY_SLIDE_EASING, OVERLAY_SLIDE_MS, noteCanvasPointer, overlayPassThroughMs } from '@/lib/overlayTiming';
import { createTestSession, openInSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
let canvas: HTMLElement;
let shown: RenderResult;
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
  shown = renderInSession(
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

  describe('Escape from a field in it, with the Key open under it', () => {
    /** A focusable element inside the open panel, with these attributes. */
    const fieldInPanel = (tag: string, attributes: Record<string, string>) => {
      const el = document.createElement(tag);
      for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
      overlay()!.appendChild(el);
      return el;
    };
    const pressEscape = (el: Element) => {
      const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        el.dispatchEvent(e);
      });
      return e;
    };
    beforeEach(() => {
      act(() => useUiStore.setState({ showCanvasKey: true }));
      renderInSession(<CanvasKey />, session);
      select('q');
    });
    afterEach(() => useUiStore.setState({ showCanvasKey: false }));

    it('from a checkbox, which has no Escape of its own, closes the panel, the topmost layer, and then the Key', () => {
      const checkbox = fieldInPanel('button', { role: 'checkbox' });
      act(() => checkbox.focus());
      expect(pressEscape(checkbox).defaultPrevented).toBe(true);
      expect(overlay()).toBeNull();
      expect(useUiStore.getState().showCanvasKey).toBe(true);
      expect(document.activeElement).toBe(canvas);
      pressEscape(canvas);
      expect(useUiStore.getState().showCanvasKey).toBe(false);
    });

    it('typed in a text field, leaves the panel and the Key open', () => {
      const field = fieldInPanel('input', { type: 'text' });
      act(() => field.focus());
      expect(pressEscape(field).defaultPrevented).toBe(false);
      expect(overlay()).not.toBeNull();
      expect(useUiStore.getState().showCanvasKey).toBe(true);
    });
  });

  it('stays closed in focus mode when something is selected', () => {
    act(() => useUiStore.setState({ focusMode: true }));
    select('q');
    expect(overlay()).toBeNull();
  });
});

describe("a walk step's selection", () => {
  const EDGE: Edge = { from: { node: 'q' }, to: { node: 'r' } };
  const nodeStep = (nodeId: string): DiffStep => ({
    kind: 'node', canvasId: ROOT_CANVAS_KEY, path: [], nodeId, status: 'modified', subsystem: false, properties: [],
  });
  const edgeStep: DiffStep = { kind: 'edge', canvasId: ROOT_CANVAS_KEY, path: [], edge: EDGE, status: 'added', properties: [] };
  const walk = (step: DiffStep) => act(() => revealStep(session, step));
  const close = () => act(() => useUiStore.getState().setRightOverlayOpen(false));

  it('leaves the details panel closed below the breakpoint: the change list shows the step', () => {
    walk(nodeStep('q'));
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['q']);
    expect(overlay()).toBeNull();
    walk(edgeStep);
    expect([...session.canvas.getState().selectedEdgeKeys]).toEqual([edgeRefKey(EDGE)]);
    expect(overlay()).toBeNull();
  });

  it('closes the panel when it was open: open, it would hide the step', () => {
    select('r');
    expect(overlay()).not.toBeNull();
    walk(nodeStep('q'));
    expect(overlay()).toBeNull();
    expect([...session.canvas.getState().selectedNodeIds]).toEqual(['q']);
  });

  it('closes it when the step selects what is selected already', () => {
    select('q');
    expect(overlay()).not.toBeNull();
    walk(nodeStep('q'));
    expect(overlay()).toBeNull();
  });

  it('closes it whatever it shows, on a removed step too', () => {
    act(() => useUiStore.setState({ rightPanelMode: 'validation', rightOverlayOpen: true }));
    expect(overlay()).not.toBeNull();
    walk({ ...nodeStep('gone'), status: 'removed' });
    expect(overlay()).toBeNull();
  });

  it('is the walk’s only until the selection next changes: an ordinary selection opens the panel, even of what the walk selected', () => {
    walk(nodeStep('q'));
    select('r');
    expect(overlay()).not.toBeNull();
    close();
    select('q');
    expect(overlay()).not.toBeNull();
  });

  it('made while the panel was not shown (a box at least as wide as the breakpoint), keeps it closed as the box narrows', () => {
    shown.unmount();
    walk(nodeStep('q'));
    renderInSession(<RightPanelOverlay />, session);
    expect(overlay()).toBeNull();
    // Another selection opens it, as any does.
    select('r');
    expect(overlay()).not.toBeNull();
  });

  it('made while the panel was not shown, is the walk’s no more once the selection changed there', () => {
    shown.unmount();
    walk(nodeStep('q'));
    select('r');
    renderInSession(<RightPanelOverlay />, session);
    // Shown afresh with something selected, it opens as it always has.
    expect(overlay()).not.toBeNull();
    close();
    select('q');
    expect(overlay()).not.toBeNull();
  });

  describe('a tap on what it selected opens the panel', () => {
    const tap = { detail: 1, shiftKey: false, metaKey: false, ctrlKey: false } as const;

    beforeEach(async () => {
      await openInSession(session, {
        'archcanvas/main.yaml': {
          apiVersion: 'archcanvas/v1',
          project: { name: 'Walk' },
          nodes: [
            { id: 'q', type: 'compute/service', position: { x: 0, y: 0 } },
            { id: 'r', type: 'compute/service', position: { x: 300, y: 0 } },
          ],
          edges: [EDGE],
        },
      });
      flowProps.last = undefined;
      renderInSession(<ReactFlowProvider><Canvas /></ReactFlowProvider>, session);
      expect(flowProps.last).toBeDefined();
    });

    it('a node', () => {
      walk(nodeStep('q'));
      expect(overlay()).toBeNull();
      const onNodeClick = flowProps.last!.onNodeClick as (e: unknown, node: unknown) => void;
      act(() => onNodeClick({ ...tap, target: document.body }, { id: 'q', position: { x: 0, y: 0 }, data: {} }));
      expect(overlay()).not.toBeNull();
    });

    it('an edge', () => {
      walk(edgeStep);
      expect(overlay()).toBeNull();
      const onEdgeClick = flowProps.last!.onEdgeClick as (e: unknown, edge: unknown) => void;
      act(() => onEdgeClick({ ...tap, target: document.body }, { id: edgeRefKey(EDGE), data: { edge: EDGE } }));
      expect([...session.canvas.getState().selectedEdgeKeys]).toEqual([edgeRefKey(EDGE)]);
      expect(overlay()).not.toBeNull();
    });
  });
});
