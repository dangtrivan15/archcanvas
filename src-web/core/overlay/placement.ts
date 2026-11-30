import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { parseAddress } from './address';
import type { ProjectIndex } from './projectIndex';
import type { DeploymentZoneTree } from './zones';

export type PlacementVia = 'explicit' | `inherited:${string}` | 'default' | 'unplaced' | 'conflict';

export interface Placement {
  /** Zone path the node is placed in. */
  zone?: string;
  /** Nearest trust-bearing zone at or above `zone`. */
  trustZone?: string;
  /** That zone's trust level. */
  trust?: string;
  via: PlacementVia;
}

interface Candidate {
  zonePath: string;
  /** The place entry as written in the file. */
  entry: string;
}

export function resolvePlacements(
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

  const place = (address: string, zonePath: string, via: PlacementVia) => {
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
