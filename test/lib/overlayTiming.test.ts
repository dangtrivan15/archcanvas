import { describe, expect, it } from 'vitest';
import { DOUBLE_TAP_MS } from '@/lib/touchGestures';
import {
  DOUBLE_CLICK_MS,
  OVERLAY_SLIDE_EASING,
  OVERLAY_SLIDE_MS,
  noteCanvasPointer,
  overlayPassThroughMs,
} from '@/lib/overlayTiming';

describe('the details overlay’s timing', () => {
  it('slides in on an accelerating curve, and a double-click is the usual system interval', () => {
    expect(OVERLAY_SLIDE_EASING).toBe('cubic-bezier(0.4, 0, 0.8, 0.4)');
    expect(DOUBLE_CLICK_MS).toBe(500);
    expect(OVERLAY_SLIDE_MS).toBeGreaterThan(0);
  });

  it('after a finger, passes input through for the slide or a double-tap, whichever is longer', () => {
    expect(overlayPassThroughMs('touch')).toBe(Math.max(OVERLAY_SLIDE_MS, DOUBLE_TAP_MS));
    expect(overlayPassThroughMs('touch')).toBeGreaterThanOrEqual(DOUBLE_TAP_MS);
    expect(overlayPassThroughMs('touch')).toBeGreaterThanOrEqual(OVERLAY_SLIDE_MS);
  });

  it('after a mouse, a pen or an unknown pointer, for the slide or a double-click, whichever is longer', () => {
    for (const type of ['mouse', 'pen', '']) {
      expect(overlayPassThroughMs(type)).toBe(Math.max(OVERLAY_SLIDE_MS, DOUBLE_CLICK_MS));
      expect(overlayPassThroughMs(type)).toBeGreaterThanOrEqual(DOUBLE_CLICK_MS);
      expect(overlayPassThroughMs(type)).toBeGreaterThanOrEqual(OVERLAY_SLIDE_MS);
    }
  });

  it('by default goes by the pointer that last went down on the canvas', () => {
    noteCanvasPointer('touch');
    expect(overlayPassThroughMs()).toBe(overlayPassThroughMs('touch'));
    noteCanvasPointer('mouse');
    expect(overlayPassThroughMs()).toBe(overlayPassThroughMs('mouse'));
  });
});
