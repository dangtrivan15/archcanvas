import { describe, it, expect } from 'vitest';
import { paneDoubleTap } from '@/components/canvas/paneDoubleTap';

const MAX = 2;

describe('paneDoubleTap', () => {
  it('zooms in at the fit level: a canvas just fitted is not zoomed in', () => {
    expect(paneDoubleTap(0.8, 0.8, MAX)).toBe('zoom-in');
  });

  it('zooms in below the fit level', () => {
    expect(paneDoubleTap(0.4, 0.8, MAX)).toBe('zoom-in');
  });

  it('fits once zoomed in past the fit level', () => {
    expect(paneDoubleTap(1.6, 0.8, MAX)).toBe('fit');
  });

  it('allows 1% over the fit level before it counts as zoomed in', () => {
    expect(paneDoubleTap(0.8 * 1.009, 0.8, MAX)).toBe('zoom-in');
    expect(paneDoubleTap(0.8 * 1.011, 0.8, MAX)).toBe('fit');
  });

  it('fits at the zoom limit, where zooming in would do nothing', () => {
    expect(paneDoubleTap(MAX, MAX, MAX)).toBe('fit');
    expect(paneDoubleTap(MAX, 3, MAX)).toBe('fit');
  });

  it('always zooms in with nothing to fit', () => {
    expect(paneDoubleTap(1.6, null, MAX)).toBe('zoom-in');
    expect(paneDoubleTap(MAX, null, MAX)).toBe('zoom-in');
  });
});
