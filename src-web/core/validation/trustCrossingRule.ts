import type { LoadedDeployment } from '@/storage/deploymentLoader';
import type { Zone } from '@/types/deploymentSchema';
import type { Crossing } from '@/core/overlay/crossings';
import { edgeKeyOf, edgeLabelOf } from '@/core/overlay/address';
import type { Severity, ValidationFinding } from './types';

export const TRUST_CROSSING_RULE_ID = 'trust-crossing-unenforced';

const SEVERITY: Record<Crossing['direction'], Severity> = {
  up: 'critical',
  lateral: 'warning',
  unknown: 'warning',
  down: 'info',
};

function findZone(zones: Zone[], path: string): Zone | undefined {
  let level = zones;
  let found: Zone | undefined;
  for (const id of path.split('/')) {
    found = level.find((z) => z.id === id);
    if (!found) return undefined;
    level = found.zones ?? [];
  }
  return found;
}

function side(d: LoadedDeployment, trustZone: string | undefined): string {
  if (trustZone === undefined) return 'an unassigned zone';
  const trust = findZone(d.data.zones, trustZone)?.trust;
  return trust === undefined ? trustZone : `${trustZone} (${trust})`;
}

export function trustCrossingFindings(deployment: LoadedDeployment, crossings: Crossing[]): ValidationFinding[] {
  return crossings
    .filter((c) => !c.enforced)
    .map((c) => ({
      ruleId: TRUST_CROSSING_RULE_ID,
      severity: SEVERITY[c.direction],
      title: 'Trust crossing unenforced',
      message: `${edgeLabelOf(c.from, c.fromPort, c.to, c.toPort)} crosses from ${side(deployment, c.fromTrustZone)} into ${side(deployment, c.toTrustZone)} with no enforcement`,
      canvasId: c.canvas,
      edgeKey: edgeKeyOf(c.from, c.fromPort, c.to, c.toPort),
      suggestion:
        'Add enforcedBy to the zone being entered, add a crossings[] note for this edge, or route the edge through a trust-enforcer node.',
      file: deployment.filePath,
      address: c.from,
      deployment: deployment.name,
      source: 'builtin-rule' as const,
    }));
}
