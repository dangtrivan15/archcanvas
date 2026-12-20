/**
 * The details panel over the canvas (below OVERLAY_BREAKPOINT_PX, uiStore.ts) opens on the tap or click that
 * selects a node. That may be the first half of a double-tap or double-click, whose second half must still
 * reach the node, which the panel may now cover. So the panel slides in at once, and passes pointer input
 * through to the canvas until it has settled.
 */
import { DOUBLE_TAP_MS } from './touchGestures';

/** How long the panel takes to slide in from the canvas's right edge. */
export const OVERLAY_SLIDE_MS = 250;
/** Slow at first, then faster: the panel has barely moved while a second tap may still come. */
export const OVERLAY_SLIDE_EASING = 'cubic-bezier(0.4, 0, 0.8, 0.4)';
/** The longest a second click may follow the first and still make a double-click: the usual system setting. */
export const DOUBLE_CLICK_MS = 500;

let lastPointerType = '';

/** Notes the kind of pointer that went down on the canvas, which is what selects a node there. */
export function noteCanvasPointer(pointerType: string): void {
  lastPointerType = pointerType;
}

/**
 * How long a panel opening now passes pointer input through: its slide, or the time the second half of a
 * double-tap (after a finger) or a double-click (after any other pointer) may still take, whichever is longer.
 */
export function overlayPassThroughMs(pointerType: string = lastPointerType): number {
  return Math.max(OVERLAY_SLIDE_MS, pointerType === 'touch' ? DOUBLE_TAP_MS : DOUBLE_CLICK_MS);
}
