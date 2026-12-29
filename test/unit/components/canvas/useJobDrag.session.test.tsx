import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { jobDropTargetOf, useJobDrag } from '@/components/canvas/hooks/useJobDrag';
import { useCanvasKeyboard } from '@/components/canvas/hooks/useCanvasKeyboard';
import type { JobDrag } from '@/store/canvasStore';
import type { Session } from '@/session';
import { createTestSession, wrapperFor } from '../../../helpers/session';
import { stackRegistry } from '../../../helpers/stackTypes';

enablePatches();

const ROOT = ROOT_CANVAS_KEY;
let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.types.setState({ registry: stackRegistry() });
  const loaded = {
    filePath: 'archcanvas/main.yaml',
    data: {
      nodes: [{
        id: 'pg',
        type: 'test-stack/server',
        jobs: [{ type: 'data/database', name: 'database' }, { type: 'ai/vector-store', name: 'vectors' }],
      }],
    } as unknown as Canvas,
  };
  session.file.setState({
    project: { root: loaded, canvases: new Map([[ROOT, loaded]]), byFile: new Map([[loaded.filePath, loaded]]), errors: [] } as never,
    dirtyCanvases: new Set(),
  });
});

const pointer = (type: string, x: number, y: number) =>
  document.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true }));
const data = () => session.file.getState().getCanvas(ROOT)!.data;
const DRAG: JobDrag = { nodeId: 'pg', job: 'vectors', x: 10, y: 10 };

/** A drop that writes: it splits the dragged job off into its own box. */
const splitting = () =>
  vi.fn((drag: JobDrag) => {
    session.graph.getState().editJobs(ROOT, { kind: 'split', nodeId: drag.nodeId, job: drag.job, newId: 'split' });
  });

describe('useJobDrag', () => {
  it('Escape during a job drag ends it without writing', () => {
    const onDrop = splitting();
    const onGoUp = vi.fn();
    renderHook(() => {
      useCanvasKeyboard({ onGoUp });
      useJobDrag(onDrop);
    }, { wrapper: wrapperFor(session) });
    act(() => session.canvas.getState().startJobDrag(DRAG));
    const before = data();

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(session.canvas.getState().jobDrag).toBeNull();
    // The drag took the Escape: the canvas under it doesn't go up a level.
    expect(onGoUp).not.toHaveBeenCalled();

    // The release that follows drops nothing.
    act(() => pointer('pointerup', 50, 50));
    expect(onDrop).not.toHaveBeenCalled();
    expect(data()).toBe(before);
    expect(session.history.getState().undoStack).toHaveLength(0);
  });

  it('the pointer moves the drag, and letting go drops the job where it is', () => {
    const onDrop = vi.fn();
    renderHook(() => useJobDrag(onDrop), { wrapper: wrapperFor(session) });
    act(() => session.canvas.getState().startJobDrag(DRAG));

    act(() => pointer('pointermove', 30, 40));
    expect(session.canvas.getState().jobDrag).toEqual({ ...DRAG, x: 30, y: 40 });
    act(() => pointer('pointerup', 35, 45));
    expect(session.canvas.getState().jobDrag).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith({ ...DRAG, x: 30, y: 40 }, { x: 35, y: 45 });

    // Over: a later release drops nothing more.
    act(() => pointer('pointerup', 35, 45));
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it('a cancelled pointer ends it with nothing dropped', () => {
    const onDrop = splitting();
    renderHook(() => useJobDrag(onDrop), { wrapper: wrapperFor(session) });
    act(() => session.canvas.getState().startJobDrag(DRAG));
    const before = data();
    act(() => pointer('pointercancel', 30, 40));
    expect(session.canvas.getState().jobDrag).toBeNull();
    act(() => pointer('pointerup', 30, 40));
    expect(onDrop).not.toHaveBeenCalled();
    expect(data()).toBe(before);
  });

  it('a canvas that goes away mid-drag ends it', () => {
    const { unmount } = renderHook(() => useJobDrag(vi.fn()), { wrapper: wrapperFor(session) });
    act(() => session.canvas.getState().startJobDrag(DRAG));
    unmount();
    expect(session.canvas.getState().jobDrag).toBeNull();
  });
});

describe('jobDropTargetOf', () => {
  /** A canvas as ReactFlow draws it: a node, a zone's frame and an edge in the viewport, and the controls. */
  function flow() {
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="react-flow">
        <div class="react-flow__pane">
          <div class="react-flow__viewport">
            <svg class="react-flow__edges"><g class="react-flow__edge" data-id="e1"><path id="edge"></path></g></svg>
            <div class="react-flow__node react-flow__node-archZoneFrame" data-id="vpc"><div id="frame-label"></div></div>
            <div class="react-flow__node react-flow__node-archNode" data-id="pg"><div id="label"></div></div>
          </div>
        </div>
        <div class="react-flow__panel react-flow__controls"><button id="zoom"></button></div>
      </div>
      <div id="panel"></div>`;
    const $ = (sel: string) => root.querySelector(sel)!;
    const stack = (...sels: string[]) => sels.map($);
    return { flowEl: $('.react-flow'), stack };
  }

  it('finds the node under the point, or the empty canvas; a zone and an edge count as the canvas', () => {
    const { flowEl, stack } = flow();
    const base = ['.react-flow__viewport', '.react-flow__pane', '.react-flow'];
    expect(jobDropTargetOf(stack('#label', '[data-id="pg"]', ...base), flowEl)).toEqual({ kind: 'node', id: 'pg' });
    expect(jobDropTargetOf(stack('#frame-label', '[data-id="vpc"]', ...base), flowEl)).toEqual({ kind: 'pane' });
    expect(jobDropTargetOf(stack('#edge', '[data-id="e1"]', '.react-flow__edges', ...base), flowEl)).toEqual({ kind: 'pane' });
    expect(jobDropTargetOf(stack('.react-flow__pane', '.react-flow'), flowEl)).toEqual({ kind: 'pane' });
  });

  it('finds nothing over the controls, over anything drawn on top of the canvas, or off it', () => {
    const { flowEl, stack } = flow();
    expect(jobDropTargetOf(stack('#zoom', '.react-flow__controls', '.react-flow'), flowEl)).toBeNull();
    expect(jobDropTargetOf(stack('#panel', '.react-flow__pane', '.react-flow'), flowEl)).toBeNull();
    expect(jobDropTargetOf([], flowEl)).toBeNull();
    expect(jobDropTargetOf(stack('#label'), null)).toBeNull();
  });
});
