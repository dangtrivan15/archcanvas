export interface Address {
  canvas: string;
  node?: string;
}

/** Splits on the first ':' so node ids that contain ':' stay addressable. */
export function parseAddress(s: string): Address | null {
  if (!s) return null;
  const i = s.indexOf(':');
  if (i === -1) return { canvas: s };
  const canvas = s.slice(0, i);
  const node = s.slice(i + 1);
  if (!canvas || !node) return null;
  return { canvas, node };
}

export function formatAddress(a: Address): string {
  return a.node === undefined ? a.canvas : `${a.canvas}:${a.node}`;
}

/** True for ids that collide with address syntax: ':', '/', '@' or whitespace. */
export function isUnsafeId(id: string): boolean {
  return /[:/@\s]/.test(id);
}

/** '.archcanvas/svc-orders.yaml' -> 'svc-orders' */
export function canvasNameOf(filePath: string): string {
  const base = filePath.slice(filePath.lastIndexOf('/') + 1);
  return base.replace(/\.yaml$/, '');
}
