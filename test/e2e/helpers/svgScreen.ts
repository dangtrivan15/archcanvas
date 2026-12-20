import type { JSHandle, Page } from '@playwright/test';

/** The matrix from an SVG element's user units to page coordinates (CSS px). */
export type ScreenMatrix = (el: SVGGraphicsElement) => DOMMatrix;

/**
 * `getScreenCTM()` that holds on both engines, as a function to hand into `page.evaluate`.
 *
 * WebKit's `getScreenCTM()` on SVG inside the CSS-transformed `.react-flow__viewport` keeps the
 * translation but drops the `scale()`. This builds the matrix from the outermost `<svg>`'s CSS box
 * (its origin and its scale), times the element's own `getCTM()`, which is relative to that `<svg>`
 * and so involves no HTML transform. It assumes that `<svg>` has no `viewBox` (its user units are
 * its CSS px, as in ReactFlow's edge layer) and that nothing above it rotates or skews.
 */
export function screenMatrix(page: Page): Promise<JSHandle<ScreenMatrix>> {
  return page.evaluateHandle(() => (el: SVGGraphicsElement) => {
    let svg = el instanceof SVGSVGElement ? el : el.ownerSVGElement!;
    while (svg.ownerSVGElement) svg = svg.ownerSVGElement;
    const box = svg.getBoundingClientRect();
    const scale = box.width / parseFloat(getComputedStyle(svg).width);
    const local = el === svg ? new DOMMatrix() : DOMMatrix.fromMatrix(el.getCTM()!);
    return new DOMMatrix([scale, 0, 0, scale, box.left, box.top]).multiply(local);
  });
}
