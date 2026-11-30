/**
 * The one key for an edge in findings: 'main:a→main:b', with '#port' on an
 * endpoint that names a port, so two edges that differ only by port stay distinct.
 */
export function edgeKeyOf(from: string, fromPort: string | undefined, to: string, toPort: string | undefined): string {
  const end = (address: string, port: string | undefined) => (port === undefined ? address : `${address}#${port}`);
  return `${end(from, fromPort)}→${end(to, toPort)}`;
}
