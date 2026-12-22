/** A zoom this far over the fit level still counts as fitted: a fit lands within float error of it. */
const FITTED_TOLERANCE = 1.01;

/**
 * What a double-tap or double-click on the empty canvas does. It follows Apple's standard double
 * tap, "zoom in; zoom out if already zoomed in", with Fit View as the zoomed-out state. Past the
 * fit level, or at the zoom limit where zooming in would do nothing, it fits. Otherwise, and on a
 * canvas with nothing to fit (`fitZoom` null), it zooms in.
 */
export function paneDoubleTap(zoom: number, fitZoom: number | null, maxZoom: number): 'fit' | 'zoom-in' {
  if (fitZoom === null) return 'zoom-in';
  return zoom >= maxZoom || zoom > fitZoom * FITTED_TOLERANCE ? 'fit' : 'zoom-in';
}
