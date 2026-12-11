/**
 * Pauses the flowing dash of async edges that are outside the canvas.
 *
 * Only a hovered or selected async edge flows, but a selected one can be
 * panned or zoomed out of view, and Chromium keeps restyling and repainting an
 * animated SVG stroke there, costing main-thread time on every frame. One
 * shared IntersectionObserver marks a path that is
 * outside the canvas (plus a 100 px margin) with `data-offscreen`, and
 * EdgeRenderer.css pauses the animation on it. Edges stay mounted: SVG export,
 * e2e specs and reveal logic read the full DOM.
 */

const ATTR = 'data-offscreen';

let observer: IntersectionObserver | null = null;
let observerRoot: Element | null = null;

function observerFor(el: Element): IntersectionObserver {
  const root = el.closest('.react-flow');
  // The canvas can remount (a project is closed and another opened). An observer
  // bound to the old, detached root would report every new edge as off-screen.
  if (observer && observerRoot !== root) {
    observer.disconnect();
    observer = null;
  }
  if (!observer) {
    observerRoot = root;
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) entry.target.removeAttribute(ATTR);
          else entry.target.setAttribute(ATTR, '');
        }
      },
      { root, rootMargin: '100px' },
    );
  }
  return observer;
}

export function observe(el: Element): void {
  observerFor(el).observe(el);
}

export function unobserve(el: Element): void {
  observer?.unobserve(el);
  el.removeAttribute(ATTR);
}
