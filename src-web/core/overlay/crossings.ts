import type { NodeDefRegistry } from '@/core/registry/core';
import type { EnforcedBy } from '@/types';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { endReach } from '@/core/graph/jobs';
import { edgeKeyOf, edgeLabelOf } from './address';
import type { Placement } from './placement';
import type { IndexedEdge, ProjectIndex } from './projectIndex';
import type { ZoneTree } from './zones';

export type EnforcementSource =
  | { source: 'zone'; zone: string; kind: string; description?: string; decision?: string; node?: string }
  | { source: 'edge'; kind: string; description?: string; decision?: string; node?: string }
  | { source: 'node'; node: string; type: string; job?: string; kind: 'trust-enforcer' };

export interface Crossing {
  canvas: string;
  /** File of the canvas the edge sits on; set on resolved views. */
  file?: string;
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
  fromJob?: string;
  toJob?: string;
  protocol?: string;
  label?: string;
  /** Present only when the edge is marked `callback: true`. */
  callback?: true;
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

/**
 * Crossings of a resolved view. Enforcement is the zones entered or whose
 * allow-list rejects the source, the edge's own `enforcedBy` (inherited from a
 * base like any other field), and a `trust-enforcer` target. An edge that
 * carries `enforcedBy` but crosses nothing gives `edge-enforcement-unused`.
 */
export function deriveCrossings(
  index: ProjectIndex,
  tree: ZoneTree,
  placements: Map<string, Placement>,
  registry: NodeDefRegistry,
  file: string,
): { crossings: Crossing[]; findings: ValidationFinding[] } {
  const fileOf = (canvas: string | undefined) => (canvas === undefined ? undefined : index.canvases.get(canvas)?.filePath) ?? file;
  const crossings: Crossing[] = [];
  const findings: ValidationFinding[] = [];
  const unassigned = new Set<string>();
  /** Edges judged not to cross that still carry `enforcedBy`. */
  const unused: (IndexedEdge & { from: string; to: string })[] = [];

  const reportUnassigned = (address: string) => {
    if (unassigned.has(address)) return;
    unassigned.add(address);
    const canvas = index.nodes.get(address)?.canvas;
    findings.push(
      integrityFinding(
        'trust-unassigned',
        'warning',
        `Node '${address}' has no trust zone, but an edge connects it to a node that has one`,
        { file: fileOf(canvas), canvasId: canvas, address },
      ),
    );
  };
  const notCrossing = (ie: IndexedEdge & { from: string; to: string }) => {
    if ((ie.edge.enforcedBy ?? []).length > 0) unused.push(ie);
  };

  for (const edgeEntry of index.edges) {
    if (edgeEntry.from === null || edgeEntry.to === null) continue;
    const ie = { ...edgeEntry, from: edgeEntry.from, to: edgeEntry.to };
    // A ref node whose canvas failed has no reliable placement while the file is broken.
    if (index.inFailedCanvas(ie.from) || index.inFailedCanvas(ie.to)) continue;
    const pf = placements.get(ie.from);
    const pt = placements.get(ie.to);
    if (pf?.via === 'conflict' || pt?.via === 'conflict') continue;

    const fromTz = pf?.trustZone;
    const toTz = pt?.trustZone;
    if (fromTz === undefined && toTz === undefined) {
      notCrossing(ie);
      continue;
    }
    if (fromTz !== undefined && fromTz === toTz) {
      notCrossing(ie);
      continue;
    }

    let direction: Crossing['direction'] = 'unknown';
    if (fromTz !== undefined && toTz !== undefined) {
      const lf = tree.levelOf(pf?.trust ?? '');
      const lt = tree.levelOf(pt?.trust ?? '');
      if (lf >= 0 && lt >= 0) direction = lt > lf ? 'up' : lt < lf ? 'down' : 'lateral';
    } else {
      if (!tree.usesTrust) {
        notCrossing(ie);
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
    for (const e of ie.edge.enforcedBy ?? []) enforcedBy.push({ source: 'edge', ...entryFields(e) });

    const target = index.nodes.get(ie.to)?.node;
    const reach = target && !('ref' in target) ? endReach(target, ie.edge.to, registry) : undefined;
    if (reach) {
      const tags = registry.resolve(reach.type)?.metadata.tags ?? [];
      if (tags.includes(TRUST_ENFORCER_TAG)) {
        enforcedBy.push({
          source: 'node',
          node: ie.to,
          type: reach.kind === 'job' ? reach.job.type : (target as { type: string }).type,
          ...(reach.kind === 'job' ? { job: reach.job.name } : {}),
          kind: TRUST_ENFORCER_TAG,
        });
      }
    }

    const c: Crossing = { canvas: ie.canvas, from: ie.from, to: ie.to, direction, enforcedBy, enforced: enforcedBy.length > 0 };
    const canvasFile = index.canvases.get(ie.canvas)?.filePath;
    if (canvasFile !== undefined) c.file = canvasFile;
    if (fromZone !== undefined) c.fromZone = fromZone;
    if (fromPort !== undefined) c.fromPort = fromPort;
    if (toPort !== undefined) c.toPort = toPort;
    if (ie.edge.from.job !== undefined) c.fromJob = ie.edge.from.job;
    if (ie.edge.to.job !== undefined) c.toJob = ie.edge.to.job;
    if (ie.edge.protocol !== undefined) c.protocol = ie.edge.protocol;
    if (ie.edge.label !== undefined) c.label = ie.edge.label;
    if (ie.edge.callback === true) c.callback = true;
    if (toZone !== undefined) c.toZone = toZone;
    if (fromTz !== undefined) c.fromTrustZone = fromTz;
    if (toTz !== undefined) c.toTrustZone = toTz;
    crossings.push(c);
  }

  crossings.sort(
    (a, b) => cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.fromPort, b.fromPort) || cmp(a.toPort, b.toPort) || cmp(a.fromJob, b.fromJob) || cmp(a.toJob, b.toJob),
  );

  for (const ie of unused) {
    findings.push(
      integrityFinding(
        'edge-enforcement-unused',
        'warning',
        `${edgeLabelOf({ ...ie.edge.from, node: ie.from }, { ...ie.edge.to, node: ie.to })} sets enforcedBy but does not cross a trust boundary`,
        {
          file: fileOf(ie.canvas),
          canvasId: ie.canvas,
          address: ie.from,
          edgeKey: edgeKeyOf({ ...ie.edge.from, node: ie.from }, { ...ie.edge.to, node: ie.to }),
        },
      ),
    );
  }
  return { crossings, findings };
}
