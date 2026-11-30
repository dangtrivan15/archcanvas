import type { LoadedDeployment } from '@/storage/deploymentLoader';
import type { NodeDefRegistry } from '@/core/registry/core';
import type { EnforcedBy } from '@/types/deploymentSchema';
import { integrityFinding, type FindingLocation } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { edgeKeyOf, edgeLabelOf, formatAddress, parseAddress } from './address';
import type { Placement } from './placement';
import type { IndexedEdge, ProjectIndex } from './projectIndex';
import type { DeploymentZoneTree, ZoneEntryBase, ZoneTree, ZoneTreeOf } from './zones';

export type EnforcementSource =
  | { source: 'zone'; zone: string; kind: string; description?: string; decision?: string; node?: string }
  | { source: 'edge'; kind: string; description?: string; decision?: string; node?: string }
  | { source: 'crossing'; kind: string; description?: string; decision?: string; node?: string }
  | { source: 'node'; node: string; type: string; kind: 'trust-enforcer' };

export interface Crossing {
  canvas: string;
  /** File of the canvas the edge sits on; set on resolved views. */
  file?: string;
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
  protocol?: string;
  label?: string;
  /** Zone path the source is placed in; omitted when the source is unplaced. */
  fromZone?: string;
  toZone?: string;
  fromTrustZone?: string;
  toTrustZone?: string;
  direction: 'up' | 'down' | 'lateral' | 'unknown';
  enforcedBy: EnforcementSource[];
  enforced: boolean;
}

const TRUST_ENFORCER_TAG = 'trust-enforcer';

function entryFields(e: EnforcedBy): { kind: string; description?: string; decision?: string; node?: string } {
  const out: { kind: string; description?: string; decision?: string; node?: string } = { kind: e.kind };
  if (e.description !== undefined) out.description = e.description;
  if (e.decision !== undefined) out.decision = e.decision;
  if (e.node !== undefined) out.node = e.node;
  return out;
}

function cmp(a: string | undefined, b: string | undefined): number {
  const x = a ?? '';
  const y = b ?? '';
  return x < y ? -1 : x > y ? 1 : 0;
}

interface CoreInput {
  index: ProjectIndex;
  tree: ZoneTreeOf<ZoneEntryBase>;
  /** Where an endpoint sits; undefined when it has no placement. */
  place: (address: string) => Placement | undefined;
  registry: NodeDefRegistry;
  /** Enforcement from outside the zones and the target type, per edge; sits between them in the result. */
  extra: (ie: IndexedEdge & { from: string; to: string }, fromPort?: string, toPort?: string) => EnforcementSource[];
  /** Location fields for a finding about the node at `address`. */
  locate: (address: string) => FindingLocation;
  /** Called for each edge that was judged and is not a crossing. */
  onNotCrossing?: (ie: IndexedEdge & { from: string; to: string }) => void;
  withFile: boolean;
}

function deriveCore(inp: CoreInput): { crossings: Crossing[]; findings: ValidationFinding[] } {
  const { index, tree, place, registry } = inp;
  const crossings: Crossing[] = [];
  const findings: ValidationFinding[] = [];
  const unassigned = new Set<string>();

  const reportUnassigned = (address: string) => {
    if (unassigned.has(address)) return;
    unassigned.add(address);
    findings.push(
      integrityFinding(
        'trust-unassigned',
        'warning',
        `Node '${address}' has no trust zone, but an edge connects it to a node that has one`,
        { ...inp.locate(address), canvasId: index.nodes.get(address)?.canvas, address },
      ),
    );
  };

  for (const edgeEntry of index.edges) {
    if (edgeEntry.from === null || edgeEntry.to === null) continue;
    const ie = { ...edgeEntry, from: edgeEntry.from, to: edgeEntry.to };
    // A ref node whose canvas failed has no reliable placement while the file is broken.
    if (index.inFailedCanvas(ie.from) || index.inFailedCanvas(ie.to)) continue;
    const pf = place(ie.from);
    const pt = place(ie.to);
    if (pf?.via === 'conflict' || pt?.via === 'conflict') continue;

    const fromTz = pf?.trustZone;
    const toTz = pt?.trustZone;
    if (fromTz === undefined && toTz === undefined) {
      inp.onNotCrossing?.(ie);
      continue;
    }
    if (fromTz !== undefined && fromTz === toTz) {
      inp.onNotCrossing?.(ie);
      continue;
    }

    let direction: Crossing['direction'] = 'unknown';
    if (fromTz !== undefined && toTz !== undefined) {
      const lf = tree.levelOf(pf?.trust ?? '');
      const lt = tree.levelOf(pt?.trust ?? '');
      if (lf >= 0 && lt >= 0) direction = lt > lf ? 'up' : lt < lf ? 'down' : 'lateral';
    } else {
      if (!tree.usesTrust) {
        inp.onNotCrossing?.(ie);
        continue;
      }
      reportUnassigned(fromTz === undefined ? ie.from : ie.to);
    }

    const fromZone = pf?.zone;
    const toZone = pt?.zone;
    const enforcedBy: EnforcementSource[] = [];

    // Zones entered, then zones whose allow-list rejects the source (even
    // when they contain it). A zone contributes once.
    const seen = new Set<string>();
    if (toZone !== undefined) {
      const sourceChain = new Set(fromZone === undefined ? [] : tree.ancestorsOrSelf(fromZone).map((z) => z.path));
      for (const z of tree.ancestorsOrSelf(toZone)) {
        const entered = !sourceChain.has(z.path);
        // An unplaced source is admitted only by a zone with no allow-list.
        const governs = z.acceptsFrom !== undefined && (fromZone === undefined || !tree.admits(z.path, fromZone));
        if (!entered && !governs) continue;
        if (seen.has(z.path)) continue;
        seen.add(z.path);
        for (const e of z.enforcedBy) enforcedBy.push({ source: 'zone', zone: z.path, ...entryFields(e) });
      }
    }

    const fromPort = ie.edge.from.port;
    const toPort = ie.edge.to.port;
    enforcedBy.push(...inp.extra(ie, fromPort, toPort));

    const target = index.nodes.get(ie.to)?.node;
    if (target && !('ref' in target) && target.type) {
      const tags = registry.resolve(target.type)?.metadata.tags ?? [];
      if (tags.includes(TRUST_ENFORCER_TAG)) {
        enforcedBy.push({ source: 'node', node: ie.to, type: target.type, kind: TRUST_ENFORCER_TAG });
      }
    }

    const c: Crossing = { canvas: ie.canvas, from: ie.from, to: ie.to, direction, enforcedBy, enforced: enforcedBy.length > 0 };
    const canvasFile = inp.withFile ? index.canvases.get(ie.canvas)?.filePath : undefined;
    if (canvasFile !== undefined) c.file = canvasFile;
    if (fromZone !== undefined) c.fromZone = fromZone;
    if (fromPort !== undefined) c.fromPort = fromPort;
    if (toPort !== undefined) c.toPort = toPort;
    if (ie.edge.protocol !== undefined) c.protocol = ie.edge.protocol;
    if (ie.edge.label !== undefined) c.label = ie.edge.label;
    if (toZone !== undefined) c.toZone = toZone;
    if (fromTz !== undefined) c.fromTrustZone = fromTz;
    if (toTz !== undefined) c.toTrustZone = toTz;
    crossings.push(c);
  }

  crossings.sort(
    (a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.fromPort, b.fromPort) || cmp(a.toPort, b.toPort),
  );
  return { crossings, findings };
}

/** @deprecated Deployment-file path. Task 16 removes it. */
export function deriveCrossings(
  index: ProjectIndex,
  tree: DeploymentZoneTree,
  placements: Map<string, Placement>,
  deployment: LoadedDeployment,
  registry: NodeDefRegistry,
): { crossings: Crossing[]; findings: ValidationFinding[] } {
  const loc = { deployment: deployment.name, file: deployment.filePath };
  const notes = (deployment.data.crossings ?? []).map((note) => {
    const from = parseAddress(note.edge.from);
    const to = parseAddress(note.edge.to);
    return {
      note,
      from: from ? index.scopeKey(formatAddress(from)) : undefined,
      to: to ? index.scopeKey(formatAddress(to)) : undefined,
      matched: false,
    };
  });

  const result = deriveCore({
    index,
    tree,
    place: (a) => placements.get(a),
    registry,
    locate: () => loc,
    withFile: false,
    extra: (ie, fromPort, toPort) => {
      const fromKey = index.scopeKey(ie.from);
      const toKey = index.scopeKey(ie.to);
      const out: EnforcementSource[] = [];
      for (const n of notes) {
        const { edge } = n.note;
        if (n.from !== fromKey || n.to !== toKey) continue;
        if (edge.fromPort !== undefined && edge.fromPort !== fromPort) continue;
        if (edge.toPort !== undefined && edge.toPort !== toPort) continue;
        n.matched = true;
        for (const e of n.note.enforcedBy) out.push({ source: 'crossing', ...entryFields(e) });
      }
      return out;
    },
  });

  for (const n of notes) {
    if (n.matched) continue;
    const { edge } = n.note;
    // The edge it describes may sit in a canvas that failed to load.
    if (index.inFailedCanvas(edge.from) || index.inFailedCanvas(edge.to)) continue;
    const ports = (p?: string) => (p === undefined ? '' : ` (port '${p}')`);
    result.findings.push(
      integrityFinding(
        'crossing-note-stale',
        'warning',
        `Crossing note '${edge.from}'${ports(edge.fromPort)} -> '${edge.to}'${ports(edge.toPort)} in deployment '${deployment.name}' matches no trust-crossing edge`,
        { ...loc, address: edge.from },
      ),
    );
  }
  return result;
}

/**
 * Where an endpoint sits for crossings and access rules: a zone node is the
 * zone itself, any other node its placement.
 */
export function endpointLocator(tree: ZoneTree, placements: Map<string, Placement>): (address: string) => Placement | undefined {
  const zoneAt = new Map<string, string>();
  for (const z of tree.byPath.values()) zoneAt.set(z.address, z.path);
  return (address) => {
    const path = zoneAt.get(address);
    if (path === undefined) return placements.get(address);
    const p: Placement = { zone: path, via: 'contained' };
    const tz = tree.trustZoneOf(path);
    if (tz) {
      p.trustZone = tz.path;
      if (tz.trust !== undefined) p.trust = tz.trust;
    }
    return p;
  };
}

/**
 * Crossings of a resolved view. Enforcement is the zones entered or whose
 * allow-list rejects the source, the edge's own `enforcedBy` (inherited from a
 * base like any other field), and a `trust-enforcer` target. An edge that
 * carries `enforcedBy` but crosses nothing gives `edge-enforcement-unused`.
 */
export function deriveCrossingsResolved(
  index: ProjectIndex,
  tree: ZoneTree,
  placements: Map<string, Placement>,
  registry: NodeDefRegistry,
  file: string,
): { crossings: Crossing[]; findings: ValidationFinding[] } {
  const fileOf = (canvas: string | undefined) => (canvas === undefined ? undefined : index.canvases.get(canvas)?.filePath) ?? file;
  const unused: Parameters<NonNullable<CoreInput['onNotCrossing']>>[0][] = [];
  const result = deriveCore({
    index,
    tree,
    place: endpointLocator(tree, placements),
    registry,
    withFile: true,
    locate: (address) => ({ file: fileOf(index.nodes.get(address)?.canvas) }),
    extra: (ie) => (ie.edge.enforcedBy ?? []).map((e): EnforcementSource => ({ source: 'edge', ...entryFields(e) })),
    onNotCrossing: (ie) => {
      if ((ie.edge.enforcedBy ?? []).length > 0) unused.push(ie);
    },
  });
  for (const ie of unused) {
    result.findings.push(
      integrityFinding(
        'edge-enforcement-unused',
        'warning',
        `${edgeLabelOf(ie.from, ie.edge.from.port, ie.to, ie.edge.to.port)} sets enforcedBy but does not cross a trust boundary`,
        {
          file: fileOf(ie.canvas),
          canvasId: ie.canvas,
          address: ie.from,
          edgeKey: edgeKeyOf(ie.from, ie.edge.from.port, ie.to, ie.edge.to.port),
        },
      ),
    );
  }
  return result;
}
