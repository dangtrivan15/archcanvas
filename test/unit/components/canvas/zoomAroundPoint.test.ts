import { describe, it, expect } from 'vitest';
import { zoomAroundPoint } from '@/components/canvas/zoomAroundPoint';

const limits = { minZoom: 0.5, maxZoom: 2 };

/** The flow coordinate drawn at container point `p` under viewport `v`. */
const flowAt = (v: { x: number; y: number; zoom: number }, p: { x: number; y: number }) => ({
  x: (p.x - v.x) / v.zoom,
  y: (p.y - v.y) / v.zoom,
});

describe('zoomAroundPoint', () => {
  it('doubles the zoom and keeps the flow point under the cursor in place', () => {
    const before = { x: 120, y: -40, zoom: 0.8 };
    const cursor = { x: 600, y: 350 };
    const after = zoomAroundPoint(before, cursor, 2, limits);
    expect(after.zoom).toBeCloseTo(1.6, 10);
    expect(after.x).toBeCloseTo(600 - (600 - 120) * 2, 10);
    expect(after.y).toBeCloseTo(350 - (350 + 40) * 2, 10);
    expect(flowAt(after, cursor).x).toBeCloseTo(flowAt(before, cursor).x, 10);
    expect(flowAt(after, cursor).y).toBeCloseTo(flowAt(before, cursor).y, 10);
  });

  it('halves the zoom around the cursor for a factor of 0.5', () => {
    const before = { x: 0, y: 0, zoom: 1.5 };
    const cursor = { x: 300, y: 200 };
    const after = zoomAroundPoint(before, cursor, 0.5, limits);
    expect(after.zoom).toBeCloseTo(0.75, 10);
    expect(flowAt(after, cursor).x).toBeCloseTo(flowAt(before, cursor).x, 10);
    expect(flowAt(after, cursor).y).toBeCloseTo(flowAt(before, cursor).y, 10);
  });

  it('clamps to the maximum zoom, still around the cursor', () => {
    const before = { x: 10, y: 20, zoom: 1.5 };
    const cursor = { x: 400, y: 300 };
    const after = zoomAroundPoint(before, cursor, 2, limits);
    expect(after.zoom).toBe(2);
    expect(flowAt(after, cursor).x).toBeCloseTo(flowAt(before, cursor).x, 10);
    expect(flowAt(after, cursor).y).toBeCloseTo(flowAt(before, cursor).y, 10);
  });

  it('clamps to the minimum zoom', () => {
    const after = zoomAroundPoint({ x: 0, y: 0, zoom: 0.6 }, { x: 100, y: 100 }, 0.5, limits);
    expect(after.zoom).toBe(0.5);
  });

  it('leaves the viewport where it is when already at the limit', () => {
    const before = { x: -250, y: 75, zoom: 2 };
    expect(zoomAroundPoint(before, { x: 500, y: 400 }, 2, limits)).toEqual(before);
  });
});
