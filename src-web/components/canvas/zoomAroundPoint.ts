import type { Viewport } from '@xyflow/react';

/**
 * The viewport after zooming by `factor` around `point` (pixels from the
 * canvas container's top-left), with the zoom clamped to the limits. The flow
 * point drawn at `point` stays there, as with d3-zoom's double-click zoom.
 */
export function zoomAroundPoint(
  viewport: Viewport,
  point: { x: number; y: number },
  factor: number,
  limits: { minZoom: number; maxZoom: number },
): Viewport {
  const zoom = Math.min(limits.maxZoom, Math.max(limits.minZoom, viewport.zoom * factor));
  const ratio = zoom / viewport.zoom;
  return {
    x: point.x - (point.x - viewport.x) * ratio,
    y: point.y - (point.y - viewport.y) * ratio,
    zoom,
  };
}
