import type { EnforcedBy } from '@/types';
import type { ProjectIndex } from './projectIndex';
import { edgeLabelOf, formatAddress, parseAddress } from './address';

/**
 * What breaks when the node at `address` goes away by a merge, as far as the app
 * can see: each `enforcedBy` entry, on a node or an edge, whose `node` is
 * `address`, and each edge in another canvas with an end on it. Edges in the
 * node's own canvas are left out: the merge moves them. One line each, for the
 * dialog that confirms the merge.
 */
export function nodeReferences(index: ProjectIndex, address: string): string[] {
  const canvas = parseAddress(address)?.canvas;
  const named = (list: EnforcedBy[] | undefined) => (list ?? []).filter((e) => e.node === address);
  const lines: string[] = [];

  for (const entry of index.nodes.values()) {
    for (const e of named(entry.node.enforcedBy)) lines.push(`enforcedBy (${e.kind}) on ${entry.address}`);
  }
  for (const ie of index.edges) {
    const guards = named(ie.edge.enforcedBy);
    const crossing = ie.canvas !== canvas && (ie.from === address || ie.to === address);
    if (guards.length === 0 && !crossing) continue;
    const { from, to } = ie.edge;
    const label = edgeLabelOf(
      { ...from, node: ie.from ?? formatAddress({ canvas: ie.canvas, node: from.node }) },
      { ...to, node: ie.to ?? formatAddress({ canvas: ie.canvas, node: to.node }) },
    );
    for (const e of guards) lines.push(`enforcedBy (${e.kind}) on ${label}`);
    if (crossing) lines.push(`arrow ${label}`);
  }
  return lines;
}
