import type { ResolvedProject, LoadedCanvas } from '@/storage/fileResolver';
import type { Node, Edge } from '@/types';
import { canvasNameOf, formatAddress, parseAddress } from './address';

export interface CanvasEntry {
  name: string;
  filePath: string;
  loaded: LoadedCanvas;
  /** Every ref node, in any loaded canvas, whose ref names this file. */
  parents: { canvas: string; refNodeId: string }[];
}

export interface NodeEntry {
  address: string;
  canvas: string;
  node: Node;
  /** Set for ref nodes whose file loaded. */
  childCanvas?: string;
}

export interface IndexedEdge {
  canvas: string;
  edge: Edge;
  /** null = endpoint unresolved */
  from: string | null;
  to: string | null;
}

export interface ProjectIndex {
  canvases: Map<string, CanvasEntry>;
  nodes: Map<string, NodeEntry>;
  edges: IndexedEdge[];
  /**
   * Names of canvases a ref node points at that could not be read or parsed.
   * Each already has its own load issue, so checks that depend on its content
   * stay quiet instead of reporting the same failure again.
   */
  failedCanvases: Set<string>;
  /** True for an address in a failed canvas, or for a ref node whose canvas failed. */
  inFailedCanvas(address: string): boolean;
  resolveEndpoint(canvas: string, endpoint: string): string | null;
  /** A ref-node address resolves to its child canvas name; anything else is returned as is. */
  scopeKey(address: string): string;
  /** One chain per path to the root, most specific first; scope keys are normalized. */
  scopeChains(nodeAddress: string): string[][];
}

export function buildProjectIndex(project: ResolvedProject): ProjectIndex {
  const canvases = new Map<string, CanvasEntry>();
  const nodes = new Map<string, NodeEntry>();
  const failedCanvases = new Set<string>();

  // By file, not by ref-node id: a canvas reached through two parents, or through
  // ref nodes that share an id, must be indexed exactly once.
  for (const loaded of project.byFile.values()) {
    const name = canvasNameOf(loaded.filePath);
    canvases.set(name, { name, filePath: loaded.filePath, loaded, parents: [] });
  }

  for (const entry of canvases.values()) {
    for (const node of entry.loaded.data.nodes ?? []) {
      const address = formatAddress({ canvas: entry.name, node: node.id });
      const ne: NodeEntry = { address, canvas: entry.name, node };
      if ('ref' in node && node.ref) {
        const child = canvasNameOf(node.ref);
        const target = canvases.get(child);
        if (target) {
          ne.childCanvas = child;
          target.parents.push({ canvas: entry.name, refNodeId: node.id });
        } else {
          // Every ref target the resolver could not load is absent from byFile.
          failedCanvases.add(child);
        }
      }
      nodes.set(address, ne);
    }
  }

  function resolveEndpoint(canvas: string, endpoint: string): string | null {
    if (endpoint.startsWith('@')) {
      const slash = endpoint.indexOf('/');
      if (slash === -1) return null;
      const refId = endpoint.slice(1, slash);
      const nodeId = endpoint.slice(slash + 1);
      const ref = nodes.get(formatAddress({ canvas, node: refId }));
      if (!ref?.childCanvas) return null;
      const addr = formatAddress({ canvas: ref.childCanvas, node: nodeId });
      return nodes.has(addr) ? addr : null;
    }
    const addr = formatAddress({ canvas, node: endpoint });
    return nodes.has(addr) ? addr : null;
  }

  function inFailedCanvas(address: string): boolean {
    const parsed = parseAddress(address);
    if (parsed && failedCanvases.has(parsed.canvas)) return true;
    const node = nodes.get(address)?.node;
    return node !== undefined && 'ref' in node && !!node.ref && failedCanvases.has(canvasNameOf(node.ref));
  }

  function scopeKey(address: string): string {
    return nodes.get(address)?.childCanvas ?? address;
  }

  function canvasChains(name: string, visited: Set<string>): string[][] {
    const parents = canvases.get(name)?.parents ?? [];
    const next = new Set(visited).add(name);
    const out: string[][] = [];
    for (const p of parents) {
      if (next.has(p.canvas)) continue;
      for (const up of canvasChains(p.canvas, next)) out.push([name, ...up]);
    }
    return out.length > 0 ? out : [[name]];
  }

  function scopeChains(nodeAddress: string): string[][] {
    const entry = nodes.get(nodeAddress);
    if (!entry) return [];
    if (entry.childCanvas) return canvasChains(entry.childCanvas, new Set());
    return canvasChains(entry.canvas, new Set()).map((c) => [nodeAddress, ...c]);
  }

  const edges: IndexedEdge[] = [];
  for (const entry of canvases.values()) {
    for (const edge of entry.loaded.data.edges ?? []) {
      edges.push({
        canvas: entry.name,
        edge,
        from: resolveEndpoint(entry.name, edge.from.node),
        to: resolveEndpoint(entry.name, edge.to.node),
      });
    }
  }

  return { canvases, nodes, edges, failedCanvases, inFailedCanvas, resolveEndpoint, scopeKey, scopeChains };
}
