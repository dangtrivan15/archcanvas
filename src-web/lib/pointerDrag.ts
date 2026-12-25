import type { Session } from '@/session';
import { popupParent, type Guest } from '@/guest/guest';
import { elementAt } from '@/guest/dom';
import { createNodeFromType } from './createNodeFromType';

interface DragState {
  typeKey: string;
  guest: Guest;
  ghost: HTMLElement;
  startX: number;
  startY: number;
  moved: boolean;
  onMove: (e: PointerEvent) => void;
  onUp: (e: PointerEvent) => void;
  /** Takes the drag off the guest's Escape stack. */
  releaseEscape: () => void;
}

let active: DragState | null = null;

/** Whether a pointer drag is currently in progress. */
export function isDragging(): boolean {
  return active !== null;
}

function cleanup(): void {
  if (!active) return;
  active.ghost.remove();
  document.removeEventListener('pointermove', active.onMove);
  document.removeEventListener('pointerup', active.onUp);
  document.removeEventListener('pointercancel', active.onUp);
  active.releaseEscape();
  active.guest.themeElement.toggleAttribute('data-type-drag', false);
  active = null;
}

function createGhost(guest: Guest, displayName: string): HTMLElement {
  const ghost = document.createElement('div');
  ghost.className = 'archcanvas-drag-ghost';
  ghost.textContent = displayName;
  Object.assign(ghost.style, {
    position: 'fixed',
    zIndex: '9999',
    pointerEvents: 'none',
    padding: '4px 10px',
    borderRadius: '6px',
    fontSize: '12px',
    fontFamily: 'inherit',
    background: 'var(--color-accent)',
    color: 'var(--color-accent-foreground, #fff)',
    opacity: '0.9',
    whiteSpace: 'nowrap',
    transform: 'translate(-50%, -50%)',
    display: 'none',
  });
  popupParent(guest).appendChild(ghost);
  return ghost;
}

// Minimum distance (px) before the gesture is treated as a drag
const DRAG_THRESHOLD = 5;

/**
 * Start a pointer-based drag from a node type item.
 * Call this from onPointerDown on the type item element.
 */
export function startDrag(
  session: Session,
  guest: Guest,
  typeKey: string,
  displayName: string,
  e: PointerEvent,
): void {
  // Clean up any stale drag (shouldn't happen, but defensive)
  if (active) cleanup();

  const ghost = createGhost(guest, displayName);
  const startX = e.clientX;
  const startY = e.clientY;

  const onMove = (me: PointerEvent) => {
    if (!active) return;
    if (!active.moved) {
      const dx = me.clientX - active.startX;
      const dy = me.clientY - active.startY;
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      active.moved = true;
      active.ghost.style.display = 'block';
    }
    // Fixed in the pop-up parent, so placed from the guest's area: the window on the website, the box in an embed.
    const area = active.guest.rect();
    active.ghost.style.left = `${me.clientX - area.left}px`;
    active.ghost.style.top = `${me.clientY - area.top}px`;
  };

  const onUp = (ue: PointerEvent) => {
    const wasMoved = active?.moved ?? false;
    const ghostWasVisible = active?.ghost.style.display === 'block';

    // Clean up before creating node (so ghost doesn't interfere with elementFromPoint)
    cleanup();

    // Only process as a drop if the user actually dragged
    if (!wasMoved || !ghostWasVisible) return;

    // Check if pointer is over the canvas, asking the root the canvas lives in
    const el = session.view.canvasElement;
    const target = el && elementAt(el, ue.clientX, ue.clientY);
    if (!el || !target || !el.contains(target)) return;

    const rf = session.view.reactFlow;
    if (!rf) return;

    const position = rf.screenToFlowPosition({
      x: ue.clientX,
      y: ue.clientY,
    });

    const canvasId = session.navigation.getState().currentCanvasId;
    createNodeFromType(session, canvasId, typeKey, position);
  };

  // The ghost is drawn over everything, so Escape cancels the drag, and closes nothing under it.
  const releaseEscape = guest.keys.pushEscape('drag', () => {
    cleanup();
    return true;
  });

  active = { typeKey, guest, ghost, startX, startY, moved: false, onMove, onUp, releaseEscape };

  // Prevent native text selection during drag (fixes WebKit blue highlight)
  guest.themeElement.toggleAttribute('data-type-drag', true);

  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);
}

/** Cancel an in-progress drag (e.g., on Escape or overlay close). */
export function cancelDrag(): void {
  cleanup();
}
