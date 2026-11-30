import type { Severity, ValidationFinding } from './types';

/** Optional location fields attached to an integrity finding. */
export interface FindingLocation {
  canvasId?: string;
  nodeId?: string;
  file?: string;
  address?: string;
  deployment?: string;
  edgeKey?: string;
  suggestion?: string;
}

/** 'placement-conflict' -> 'Placement conflict'. */
function humanize(ruleId: string): string {
  const spaced = ruleId.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * The single constructor for project-integrity findings. Findings not tied to
 * a canvas land on '__root__'. Location fields that are undefined are omitted.
 */
export function integrityFinding(
  ruleId: string,
  severity: Severity,
  message: string,
  loc: FindingLocation = {},
): ValidationFinding {
  const { canvasId, ...rest } = loc;
  const finding: ValidationFinding = {
    ruleId,
    severity,
    title: humanize(ruleId),
    message,
    canvasId: canvasId ?? '__root__',
    source: 'integrity',
  };
  for (const [k, v] of Object.entries(rest)) {
    if (v !== undefined) (finding as unknown as Record<string, unknown>)[k] = v;
  }
  return finding;
}
