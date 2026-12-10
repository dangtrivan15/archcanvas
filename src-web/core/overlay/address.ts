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

export { edgeKeyOf } from '../../types/edgeKey';

/** The edge as findings print it: "main:a → main:b", naming ports only when the edge pins them. */
/** One end of an edge for people: 'a', or "a (port 'p')". */
export function endLabelOf(address: string, port: string | undefined): string {
  return port === undefined ? address : `${address} (port '${port}')`;
}

export function edgeLabelOf(from: string, fromPort: string | undefined, to: string, toPort: string | undefined): string {
  return `${endLabelOf(from, fromPort)} → ${endLabelOf(to, toPort)}`;
}
