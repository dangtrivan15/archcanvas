/** One end of an edge as the key and the labels read it. `node` may hold an address. */
export interface EndRef {
  node: string;
  port?: string;
  job?: string;
}

/**
 * The one key for an edge in findings: 'main:a→main:b'. An end that names a job
 * carries '[job]' after the node, and one that names a port carries '#port', so
 * two edges that differ only by job or port stay distinct: 'main:pg[orders-db]#query-in'.
 */
export function edgeKeyOf(from: EndRef, to: EndRef): string {
  const end = ({ node, job, port }: EndRef) =>
    `${node}${job === undefined ? '' : `[${job}]`}${port === undefined ? '' : `#${port}`}`;
  return `${end(from)}→${end(to)}`;
}
