import type { Crossing } from '@/core/overlay/crossings';
import type { ZoneTree } from '@/core/overlay/zones';
import { edgeKeyOf, edgeLabelOf } from '@/core/overlay/address';
import type { Severity, ValidationFinding } from './types';

export const TRUST_CROSSING_RULE_ID = 'trust-crossing-unenforced';

const SEVERITY: Record<Crossing['direction'], Severity> = {
  up: 'critical',
  lateral: 'warning',
  unknown: 'warning',
  down: 'info',
};

function sideIn(tree: ZoneTree, trustZone: string | undefined): string {
  if (trustZone === undefined) return 'an unassigned zone';
  const trust = tree.byPath.get(trustZone)?.trust;
  return trust === undefined ? trustZone : `${trustZone} (${trust})`;
}

/**
 * Findings for the unenforced crossings of a resolved view. `file` is the
 * fallback for a crossing that names no canvas file.
 */
export function trustCrossingFindings(crossings: Crossing[], tree: ZoneTree, file: string): ValidationFinding[] {
  return crossings
    .filter((c) => !c.enforced)
    .map((c) => ({
      ruleId: TRUST_CROSSING_RULE_ID,
      severity: SEVERITY[c.direction],
      title: 'Trust crossing unenforced',
      message: `${edgeLabelOf({ node: c.from, job: c.fromJob, port: c.fromPort }, { node: c.to, job: c.toJob, port: c.toPort })} crosses from ${sideIn(tree, c.fromTrustZone)} into ${sideIn(tree, c.toTrustZone)} with no enforcement`,
      canvasId: c.canvas,
      edgeKey: edgeKeyOf({ node: c.from, job: c.fromJob, port: c.fromPort }, { node: c.to, job: c.toJob, port: c.toPort }),
      suggestion:
        'Add enforcedBy to the zone being entered, add enforcedBy to the edge, or route the edge through a trust-enforcer node.',
      file: c.file ?? file,
      address: c.from,
      source: 'builtin-rule' as const,
    }));
}
