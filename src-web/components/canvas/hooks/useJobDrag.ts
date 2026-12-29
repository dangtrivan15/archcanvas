import { useEffect, useEffectEvent } from 'react';
import { useSession } from '@/session';
import { useGuest } from '@/guest';
import { useCanvasStore, type JobDrag } from '@/store/canvasStore';
import type { JobDropTarget } from '@/store/jobDrop';
import type { Point } from '@/core/frames/types';
import { FRAME_NODE_TYPE } from '../mapCanvasData';

/**
 * What the elements at a point (topmost first) put a dragged job over, on the ReactFlow canvas `flow`: the nearest
 * node, else the empty canvas. A zone's frame is drawn round its members, not over them, so over one is over the
 * empty canvas; so is over an edge. Null when anything else is on top there: the canvas's controls, a panel, or
 * nothing of the canvas at all.
 */
export function jobDropTargetOf(elements: readonly Element[], flow: Element | null): JobDropTarget | null {
  if (!flow) return null;
  for (const el of elements) {
    if (el.closest('.react-flow') !== flow || el.closest('.react-flow__panel')) return null;
    const node = el.closest('.react-flow__node[data-id]');
    if (node) {
      if (node.classList.contains(`react-flow__node-${FRAME_NODE_TYPE}`)) return { kind: 'pane' };
      return { kind: 'node', id: node.getAttribute('data-id')! };
    }
    if (el.classList.contains('react-flow__pane')) return { kind: 'pane' };
  }
  return null;
}

/**
 * Runs a job drag once a group label has started it (`canvasStore.startJobDrag`). The pointer moves it, and letting
 * go ends it and drops the job at the pointer (`onDrop`, in window coordinates). Escape, a cancelled pointer, or the
 * canvas going away ends it with nothing dropped. The drag is drawn over everything, so its Escape closes nothing
 * under it.
 */
export function useJobDrag(onDrop: (drag: JobDrag, at: Point) => void): void {
  const session = useSession();
  const guest = useGuest();
  const dragging = useCanvasStore((s) => s.jobDrag !== null);
  const drop = useEffectEvent(onDrop);

  useEffect(() => {
    if (!dragging) return;
    const canvas = () => session.canvas.getState();
    const onMove = (e: PointerEvent) => canvas().moveJobDrag(e.clientX, e.clientY);
    const onUp = (e: PointerEvent) => {
      const drag = canvas().jobDrag;
      canvas().endJobDrag();
      if (drag) drop(drag, { x: e.clientX, y: e.clientY });
    };
    const onCancel = () => canvas().endJobDrag();
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    const releaseEscape = guest.keys.pushEscape('drag', () => {
      canvas().endJobDrag();
      return true;
    });
    // No text is selected along the way.
    guest.themeElement.toggleAttribute('data-type-drag', true);
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      releaseEscape();
      guest.themeElement.toggleAttribute('data-type-drag', false);
    };
  }, [dragging, guest, session]);

  useEffect(() => () => session.canvas.getState().endJobDrag(), [session]);
}
