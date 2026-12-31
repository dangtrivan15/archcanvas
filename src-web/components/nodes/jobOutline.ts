import type { BuiltinShapeName } from '@/types/nodeDefSchema';

type Shape = BuiltinShapeName | 'custom';

/** Insets at a handle's centre, in the unscaled coordinates of nodeShapes.css. */
export function outlineInset(shape: Shape, width: number, height: number, y: number, right: boolean): number {
  const t = y / height;
  const slope = Math.abs(2 * t - 1);
  const distance = Math.min(y, height - y);
  switch (shape) {
    case 'diamond': return width * slope / 2;
    case 'hexagon': return 21 * slope;
    case 'arrow-right': return right ? 40 * slope : 0;
    case 'trapezoid': return 14 * (1 - t);
    case 'parallelogram': return 21 * (right ? t : 1 - t);
    case 'octagon': return 49 * Math.max(0, 1 - distance / 18);
    case 'pentagon': return y < 20 ? width * (1 - y / 20) / 2 : 20 * (y - 20) / (height - 20);
    case 'pipe': return 10 * (1 - Math.sqrt(1 - slope * slope));
    case 'stadium':
    case 'badge':
    case 'cloud':
    case 'rounded-rect': {
      const radius = Math.min(width / 2, height / 2, shape === 'cloud' ? 50 : shape === 'rounded-rect' ? 16 : Infinity);
      const dy = Math.max(0, radius - distance);
      return radius - Math.sqrt(radius * radius - dy * dy);
    }
    default: return 0;
  }
}

/**
 * Move the actual ReactFlow handle, so the hit area and the measured edge endpoint
 * follow the dot. Measure before ReactFlow reads the handles and after any resize.
 */
export function alignJobHandles(root: HTMLElement, shape: Shape) {
  const align = () => {
    const bounds = root.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    const handles = root.querySelectorAll<HTMLElement>('.react-flow__handle');
    const offsets = Array.from(handles, (handle) => {
      const band = handle.parentElement!.getBoundingClientRect();
      const dot = handle.getBoundingClientRect();
      const right = handle.classList.contains('source');
      const y = (dot.top + dot.height / 2 - bounds.top) * height / bounds.height;
      const margin = (right ? bounds.right - band.right : band.left - bounds.left) * width / bounds.width;
      return { handle, side: right ? 'right' as const : 'left' as const, x: outlineInset(shape, width, height, y, right) - margin };
    });
    for (const { handle, side, x } of offsets) handle.style[side] = `${x}px`;
  };
  align();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(align);
  observer.observe(root);
  return () => observer.disconnect();
}
