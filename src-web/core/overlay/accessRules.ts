import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { Severity, ValidationFinding } from '@/core/validation/types';
import type { Crossing } from './crossings';
import type { ZoneEntry, ZoneTree } from './zones';

export const ACCESS_RULE_UNENFORCED_ID = 'access-rule-unenforced';
export const ACCESS_RULE_VIOLATED_ID = 'access-rule-violated';
export const TRUST_ZONE_NESTED_ID = 'trust-zone-nested';

type Direction = Crossing['direction'];

const SEVERITY: Record<Direction, Severity> = {
  up: 'critical',
  lateral: 'warning',
  unknown: 'warning',
  down: 'info',
};
const RANK: Record<Severity, number> = { critical: 3, error: 2, warning: 1, info: 0 };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const endpointKey = (address: string, port?: string) => (port === undefined ? address : `${address}#${port}`);

function directionFrom(tree: ZoneTree, source: string, target: string | undefined): Direction {
  if (target === undefined) return 'unknown';
  const a = tree.levelOf(source);
  const b = tree.levelOf(target);
  if (a < 0 || b < 0) return 'unknown';
  return a < b ? 'up' : a > b ? 'down' : 'lateral';
}

function unenforced(tree: ZoneTree, zone: ZoneEntry, base: { deployment: string; file: string }): ValidationFinding | undefined {
  if (zone.acceptsFrom === undefined || zone.enforcedBy.length > 0) return undefined;
  const own = tree.trustZoneOf(zone.path);
  const denied = [...tree.byPath.values()]
    .filter((t) => t.trust !== undefined && t !== own && !tree.admits(zone.path, t.path))
    .sort((a, b) => cmp(a.path, b.path))
    .map((t) => ({ path: t.path, trust: t.trust as string, direction: directionFrom(tree, t.trust as string, own?.trust) }));
  if (denied.length === 0) return undefined;
  const severity = denied.map((d) => SEVERITY[d.direction]).reduce((w, s) => (RANK[s] > RANK[w] ? s : w));
  const list = denied.map((d) => `${d.path} (${d.trust}, ${d.direction})`).join(', ');
  return {
    ruleId: ACCESS_RULE_UNENFORCED_ID,
    severity,
    title: 'Access rule unenforced',
    message: `Zone '${zone.path}' accepts only from ${zone.acceptsFrom.join(', ')}, but nothing enforces it; ${list} could reach it`,
    canvasId: '__root__',
    suggestion: `Add enforcedBy to zone '${zone.path}' (for example a network policy) so the allow-list is enforced.`,
    file: base.file,
    deployment: base.deployment,
    source: 'builtin-rule',
  };
}

function nested(tree: ZoneTree, inner: ZoneEntry, loc: { deployment: string; file: string }): ValidationFinding | undefined {
  if (inner.trust === undefined) return undefined;
  const chain = tree.ancestorsOrSelf(inner.path).slice(1);
  const at = chain.findIndex((z) => z.trust !== undefined && z.trust !== inner.trust);
  if (at < 0) return undefined;
  const outer = chain[at];
  if (chain.slice(0, at + 1).some((z) => z.acceptsFrom !== undefined)) return undefined;
  return integrityFinding(
    TRUST_ZONE_NESTED_ID,
    'warning',
    `Trust zone '${inner.path}' (${inner.trust}) is nested inside trust zone '${outer.path}' (${outer.trust}) and no zone between them sets acceptsFrom`,
    {
      ...loc,
      suggestion: `Model '${outer.path}' and '${inner.path}' as siblings under a parent with no trust, or add acceptsFrom on '${outer.path}'.`,
    },
  );
}

export function checkAccessRules(tree: ZoneTree, crossings: Crossing[], deployment: LoadedDeployment): ValidationFinding[] {
  const loc = { deployment: deployment.name, file: deployment.filePath };
  const zones = [...tree.byPath.values()].sort((a, b) => cmp(a.path, b.path));
  const findings: ValidationFinding[] = [];

  for (const z of zones) {
    const f = unenforced(tree, z, loc);
    if (f) findings.push(f);
  }

  const sorted = [...crossings].sort((a, b) => cmp(a.from, b.from) || cmp(a.to, b.to));
  for (const c of sorted) {
    if (c.toZone === undefined) continue;
    const rule = tree.ancestorsOrSelf(c.toZone).find(
      (z) => z.acceptsFrom !== undefined && (c.fromZone === undefined || !tree.admits(z.path, c.fromZone)),
    );
    if (!rule) continue;
    findings.push(
      integrityFinding(
        ACCESS_RULE_VIOLATED_ID,
        'error',
        `${c.from} → ${c.to} enters zone '${rule.path}', which accepts only from ${(rule.acceptsFrom ?? []).join(', ')}, from ${c.fromZone === undefined ? 'an unplaced node' : `zone '${c.fromZone}'`}`,
        {
          ...loc,
          canvasId: c.canvas,
          address: c.from,
          edgeKey: `${endpointKey(c.from, c.fromPort)}→${endpointKey(c.to, c.toPort)}`,
          suggestion: `Remove the edge, move a node into an admitted zone, or add the source zone to acceptsFrom on '${rule.path}'.`,
        },
      ),
    );
  }

  for (const z of zones) {
    const f = nested(tree, z, loc);
    if (f) findings.push(f);
  }
  return findings;
}
