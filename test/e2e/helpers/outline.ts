import type { Locator } from '@playwright/test';

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The polygon a clip-path outline is drawn with, in page px: the clip-path of the node's outline
 * layer (`::before`), resolved against that layer's box. The node itself is not clipped, so it is
 * hit everywhere in its box: a hit-test can't tell where the shape ends, this can.
 *
 * `edge: 'inner'` gives the outline's inner edge instead: the polygon of the band layer drawn just
 * inside the outline (the header's `::before`). It is placed against the node, like the outline.
 */
export function outlinePolygon(node: Locator, edge: 'outer' | 'inner' = 'outer'): Promise<Point[]> {
  return node.evaluate((el: HTMLElement, edge) => {
    const layer =
      edge === 'inner'
        ? getComputedStyle(el.querySelector(':scope > .arch-node-header')!, '::before')
        : getComputedStyle(el, '::before');
    const match = /^polygon\((.*)\)$/.exec(layer.clipPath);
    if (!match) throw new Error(`the outline layer is not clipped to a polygon: "${layer.clipPath}"`);

    const viewport = el.closest('.react-flow__viewport');
    const zoom = viewport ? new DOMMatrix(getComputedStyle(viewport).transform).a : 1;
    const own = getComputedStyle(el);
    const px = (v: string) => parseFloat(v) || 0;
    const r = el.getBoundingClientRect();
    // The layer is absolutely positioned: its box is the node's padding box less its insets.
    const left = px(own.borderLeftWidth) + px(layer.left);
    const top = px(own.borderTopWidth) + px(layer.top);
    const width = r.width / zoom - left - px(own.borderRightWidth) - px(layer.right);
    const height = r.height / zoom - top - px(own.borderBottomWidth) - px(layer.bottom);

    // Splits on `sep` outside parentheses, so `calc(100% - 20px)` stays one part.
    const split = (s: string, sep: string) => {
      const parts: string[] = [];
      let depth = 0;
      let cur = '';
      for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === sep && depth === 0) {
          parts.push(cur.trim());
          cur = '';
        } else cur += ch;
      }
      parts.push(cur.trim());
      return parts.filter(Boolean);
    };
    // A coordinate: a length, a percentage of `size`, or a calc() sum of them.
    const resolve = (expr: string, size: number) => {
      const body = expr.startsWith('calc(') ? expr.slice(5, -1) : expr;
      let total = 0;
      let sign = 1;
      for (const tok of body.split(/\s+/)) {
        if (tok === '+' || tok === '-') {
          sign = tok === '-' ? -1 : 1;
          continue;
        }
        const m = /^(-?[\d.]+)(%|px)?$/.exec(tok);
        if (!m) throw new Error(`can't resolve "${expr}" in "${layer.clipPath}"`);
        total += sign * (m[2] === '%' ? (parseFloat(m[1]) / 100) * size : parseFloat(m[1]));
        sign = 1;
      }
      return total;
    };

    const args = split(match[1], ',').filter((a) => a !== 'nonzero' && a !== 'evenodd');
    return args.map((pair) => {
      const [x, y] = split(pair, ' ');
      return { x: r.left + (left + resolve(x, width)) * zoom, y: r.top + (top + resolve(y, height)) * zoom };
    });
  }, edge);
}

/**
 * How far a box with rounded corners of `radius` stays inside a convex polygon: the least
 * distance from any point of the box, as drawn, to the polygon's edge. Negative when part of the
 * box lies outside. The box is its inner rectangle grown by `radius` in every direction, so it
 * clears an edge by the inner rectangle's nearest corner's distance less `radius`.
 */
export function clearanceInside(polygon: Point[], box: Box, radius: number): number {
  const n = polygon.length;
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const turns = polygon.map((p, i) => cross(p, polygon[(i + 1) % n], polygon[(i + 2) % n]));
  if (turns.some((t) => t > 1e-6) && turns.some((t) => t < -1e-6)) {
    throw new Error('clearanceInside needs a convex polygon');
  }
  const centre = {
    x: polygon.reduce((s, p) => s + p.x, 0) / n,
    y: polygon.reduce((s, p) => s + p.y, 0) / n,
  };
  const inner: Point[] = [
    { x: box.left + radius, y: box.top + radius },
    { x: box.right - radius, y: box.top + radius },
    { x: box.right - radius, y: box.bottom - radius },
    { x: box.left + radius, y: box.bottom - radius },
  ];
  let least = Infinity;
  for (let i = 0; i < n; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-6) continue;
    const inward = Math.sign(cross(a, b, centre));
    for (const c of inner) least = Math.min(least, (inward * cross(a, b, c)) / length - radius);
  }
  return least;
}
