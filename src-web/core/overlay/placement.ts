import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { parseAddress } from './address';
import type { ProjectIndex } from './projectIndex';
import type { DeploymentZoneTree, ZoneEntry, ZoneTree } from './zones';

export type PlacementVia = 'contained' | `inherited:${string}` | 'default' | 'unplaced' | 'conflict';
/** @deprecated Task 16 removes it with the deployment path. */
export type DeploymentPlacementVia = 'explicit' | `inherited:${string}` | 'default' | 'unplaced' | 'conflict';

export interface Placement {
  /** Zone path the node is placed in. */
  zone?: string;
  /** Nearest trust-bearing zone at or above `zone`. */
  trustZone?: string;
  /** That zone's trust level. */
  trust?: string;
  via: PlacementVia | DeploymentPlacementVia;
}

interface Candidate {
  zonePath: string;
  /** The place entry as written in the file. */
  entry: string;
}

/** @deprecated `place:`-based. Task 16 removes it with the deployment path. */
export function resolveDeploymentPlacements(
  index: ProjectIndex,
  tree: DeploymentZoneTree,
  deployment: LoadedDeployment,
): { placements: Map<string, Placement>; findings: ValidationFinding[] } {
  const findings: ValidationFinding[] = [];
  const placements = new Map<string, Placement>();
  const loc = { deployment: deployment.name, file: deployment.filePath };

  // Normalized scope key -> every place entry that names it.
  const candidates = new Map<string, Candidate[]>();
  for (const zone of tree.byPath.values()) {
    for (const entry of zone.place) {
      const key = parseAddress(entry) ? index.scopeKey(entry) : undefined;
      if (key === undefined || !(index.canvases.has(key) || index.nodes.has(key))) {
        // An entry into a canvas that failed to load is not wrong; the file is.
        if (index.inFailedCanvas(entry)) continue;
        findings.push(
          integrityFinding(
            'placement-unresolved',
            'error',
            `Zone '${zone.path}' places '${entry}', which matches no canvas or node`,
            { ...loc, address: entry },
          ),
        );
        continue;
      }
      const list = candidates.get(key) ?? [];
      list.push({ zonePath: zone.path, entry });
      candidates.set(key, list);
    }
  }

  // A default naming no zone is reported by the zone tree; treat it as absent.
  const defaultZone = deployment.data.default === undefined ? undefined : tree.byId.get(deployment.data.default);
  const warnUnplaced = tree.byPath.size > 0;

  const place = (address: string, zonePath: string, via: DeploymentPlacementVia) => {
    const p: Placement = { zone: zonePath, via };
    const tz = tree.trustZoneOf(zonePath);
    if (tz) {
      p.trustZone = tz.path;
      if (tz.trust !== undefined) p.trust = tz.trust;
    }
    placements.set(address, p);
  };

  for (const address of index.nodes.keys()) {
    let bestDepth = Infinity;
    let winners: Candidate[] = [];
    for (const chain of index.scopeChains(address)) {
      for (let depth = 0; depth < chain.length; depth++) {
        const found = candidates.get(chain[depth]);
        if (!found) continue;
        if (depth < bestDepth) {
          bestDepth = depth;
          winners = [...found];
        } else if (depth === bestDepth) {
          winners.push(...found);
        }
        break;
      }
    }

    if (winners.length > 0) {
      const zones = [...new Set(winners.map((w) => w.zonePath))];
      if (zones.length > 1) {
        const listing = winners.map((w) => `'${w.entry}' -> '${w.zonePath}'`).join(', ');
        findings.push(
          integrityFinding(
            'placement-conflict',
            'error',
            `Node '${address}' is placed in more than one zone at the same specificity: ${listing}`,
            { ...loc, address },
          ),
        );
        placements.set(address, { via: 'conflict' });
        continue;
      }
      const winner = winners[0];
      place(address, winner.zonePath, bestDepth === 0 ? 'explicit' : `inherited:${winner.entry}`);
      continue;
    }

    if (defaultZone) {
      place(address, defaultZone.path, 'default');
      continue;
    }
    placements.set(address, { via: 'unplaced' });
    // A ref node whose canvas failed most likely lost its placement with the skipped entries above.
    if (warnUnplaced && !index.inFailedCanvas(address)) {
      findings.push(
        integrityFinding('node-unplaced', 'warning', `Node '${address}' is not placed in any zone`, {
          ...loc,
          address,
        }),
      );
    }
  }

  return { placements, findings };
}

/**
 * Decides the zone of every node from containment. A zone's location is the
 * zone itself, with trust from `trustZoneOf`; `via` is 'contained' when
 * another zone holds it and 'unplaced' for a top-level zone. Any other node takes its innermost container, else the
 * default zone, else is unplaced.
 */
export function resolvePlacements(
  index: ProjectIndex,
  tree: ZoneTree,
  _file: string,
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
      continue;
    }

    if (tree.defaultPath !== undefined) {
      placements.set(address, inZone(tree.defaultPath, 'default'));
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
