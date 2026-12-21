/**
 * Pauses the flowing dash of async edges that are outside the canvas.
 *
 * Only a hovered or selected async edge flows, but a selected one can be
 * panned or zoomed out of view, and the browser keeps restyling and repainting
 * an animated SVG stroke there, costing main-thread time on every frame. A
 * watched path that is outside the canvas (plus a 100 px margin) is marked with
 * `data-offscreen`, and EdgeRenderer.css pauses the animation on it. Edges stay
 * mounted: SVG export, e2e specs and reveal logic read the full DOM.
 *
 * The boxes are compared once a frame after the viewport's transform, the
 * canvas size or the path itself changes. An IntersectionObserver can't do it:
 * WebKit gives an SVG shape an empty box at its user-space origin, so every
 * edge would read as on screen.
 */

const ATTR = 'data-offscreen';
const MARGIN = 100;

const watched = new Set<Element>();
let frame = 0;
let mutations: MutationObserver | null = null;
let resizes: ResizeObserver | null = null;

function isOffscreen(el: Element): boolean {
  const canvas = el.closest('.react-flow');
  if (!canvas) return false;
  const c = canvas.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  return b.right < c.left - MARGIN || b.left > c.right + MARGIN || b.bottom < c.top - MARGIN || b.top > c.bottom + MARGIN;
}

function check(): void {
  frame = 0;
  for (const el of watched) el.toggleAttribute(ATTR, isOffscreen(el));
}

function schedule(): void {
  if (!frame) frame = requestAnimationFrame(check);
}

export function observe(el: Element): void {
  mutations ??= new MutationObserver(schedule);
  resizes ??= new ResizeObserver(schedule);
  watched.add(el);
  // Pans and zooms land on the viewport's transform; a dragged node lands on the path's `d`.
  const viewport = el.closest('.react-flow__viewport');
  if (viewport) mutations.observe(viewport, { attributes: true, attributeFilter: ['style'] });
  mutations.observe(el, { attributes: true, attributeFilter: ['d'] });
  const canvas = el.closest('.react-flow');
  if (canvas) resizes.observe(canvas);
  schedule();
}

export function unobserve(el: Element): void {
  watched.delete(el);
  el.removeAttribute(ATTR);
  if (watched.size > 0) return;
  mutations?.disconnect();
  resizes?.disconnect();
  cancelAnimationFrame(frame);
  frame = 0;
}
