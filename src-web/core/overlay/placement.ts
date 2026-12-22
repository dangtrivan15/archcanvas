import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import type { ProjectIndex } from './projectIndex';
import type { ZoneEntry, ZoneTree } from './zones';

export type PlacementVia = 'contained' | `inherited:${string}` | 'default' | 'unplaced' | 'conflict';

export interface Placement {
  /** Zone path the node is placed in. */
  zone?: string;
  /** Nearest trust-bearing zone at or above `zone`. */
  trustZone?: string;
  /** That zone's trust level. */
  trust?: string;
  via: PlacementVia;
}

/**
 * Decides the zone of every node from containment. A zone's location is the
 * zone itself, with trust from `trustZoneOf`; `via` is 'contained' when
 * another zone holds it and 'unplaced' for a top-level zone. Any other node is
 * contained (a zone on its canvas lists it, innermost wins), inherited (its canvas's
 * ref node sits in a zone), or unplaced. When the project uses trust, a node with no
 * trust zone above its placement warns `node-unplaced`.
 */
export function resolvePlacements(
  index: ProjectIndex,
  tree: ZoneTree,
): { placements: Map<string, Placement>; findings: ValidationFinding[] } {
  const findings: ValidationFinding[] = [];
  const placements = new Map<string, Placement>();
  const zoneAt = new Map<string, ZoneEntry>();
  for (const z of tree.byPath.values()) zoneAt.set(z.address, z);

  const inZone = (zonePath: string, via: PlacementVia): Placement => {
    const p: Placement = { zone: zonePath, via };
    const tz = tree.trustZoneOf(zonePath);
    if (tz) {
      p.trustZone = tz.path;
      if (tz.trust !== undefined) p.trust = tz.trust;
    }
    return p;
  };

  /** The ref node whose containment put `zone` above a node on `canvas`. */
  const appliedRef = (canvas: string, zone: ZoneEntry, seen: Set<string>): string | undefined => {
    const next = new Set(seen).add(canvas);
    for (const parent of index.canvases.get(canvas)?.parents ?? []) {
      if (next.has(parent.canvas)) continue;
      const ref = `${parent.canvas}:${parent.refNodeId}`;
      if (parent.canvas === zone.canvas && (ref === zone.address || tree.containersOf(ref).includes(zone))) return ref;
      const up = appliedRef(parent.canvas, zone, next);
      if (up !== undefined) return up;
    }
    return undefined;
  };

  for (const entry of index.nodes.values()) {
    const { address } = entry;
    const own = zoneAt.get(address);
    if (own) {
      // A zone's location is itself; `via` says whether another zone holds it.
      placements.set(address, { ...inZone(own.path, 'contained'), via: own.parentPath === undefined ? 'unplaced' : 'contained' });
      continue;
    }

    const found = tree.containersOf(address);
    // A zone nested in another that also lists the node is not a rival of it.
    const closest = found.filter((z) => !found.some((o) => o !== z && tree.ancestorsOrSelf(o.path).includes(z)));
    const file = index.canvases.get(entry.canvas)!.filePath;
    const loc = { file, canvasId: entry.canvas, address };

    if (closest.length > 1) {
      findings.push(
        integrityFinding(
          'placement-conflict',
          'error',
          `Node '${address}' is held by more than one zone: ${closest.map((z) => `'${z.address}'`).join(', ')}`,
          loc,
        ),
      );
      placements.set(address, { via: 'conflict' });
      continue;
    }
    if (closest.length === 1) {
      const z = closest[0];
      if (z.canvas === entry.canvas) {
        placements.set(address, inZone(z.path, 'contained'));
      } else {
        const ref = appliedRef(entry.canvas, z, new Set()) ?? z.address;
        placements.set(address, inZone(z.path, `inherited:${ref}`));
      }
      if (tree.usesTrust && tree.trustZoneOf(z.path) === undefined && !index.inFailedCanvas(address)) {
        findings.push(
          integrityFinding(
            'node-unplaced',
            'warning',
            `Node '${address}' is in no trust zone; list it, or a zone that holds it, in a trusted zone's contains`,
            loc,
          ),
        );
      }
      continue;
    }

    placements.set(address, { via: 'unplaced' });
    // A ref node whose canvas failed most likely lost its placement with it.
    if (tree.usesTrust && !index.inFailedCanvas(address)) {
      findings.push(integrityFinding('node-unplaced', 'warning', `Node '${address}' is not placed in any zone`, loc));
    }
  }

  return { placements, findings };
}
