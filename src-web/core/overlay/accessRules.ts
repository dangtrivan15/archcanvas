import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { integrityFinding, type FindingLocation } from '@/core/validation/integrityFinding';
import type { Severity, ValidationFinding } from '@/core/validation/types';
import { edgeKeyOf, edgeLabelOf } from './address';
import { endpointLocator, type Crossing } from './crossings';
import type { Placement } from './placement';
import type { ProjectIndex } from './projectIndex';
import type { DeploymentZoneTree, ZoneEntryBase, ZoneTree, ZoneTreeOf } from './zones';

type Tree = ZoneTreeOf<ZoneEntryBase>;
type Zone = ZoneEntryBase;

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

function directionFrom(tree: Tree, source: string | undefined, target: string | undefined): Direction {
  if (source === undefined || target === undefined) return 'unknown';
  const a = tree.levelOf(source);
  const b = tree.levelOf(target);
  if (a < 0 || b < 0) return 'unknown';
  return a < b ? 'up' : a > b ? 'down' : 'lateral';
}

/** "accepts only from a, b", or for an empty list "accepts only its own trust domain". */
function acceptsText(zone: Zone): string {
  const list = zone.acceptsFrom ?? [];
  return list.length === 0 ? 'accepts only its own trust domain' : `accepts only from ${list.join(', ')}`;
}

/**
 * The maximal zones `zone` denies, outside the path from the top of the tree
 * down to it: a zone counts when it is not admitted and its parent is either
 * admitted or an ancestor of `zone`. That includes nested zones of another
 * trust domain inside `zone` itself. An ancestor also counts when a node is
 * placed directly in it and `zone` does not admit it: those nodes sit outside
 * `zone`. A grouping-only ancestor, holding no nodes itself, stays out.
 */
function deniedZones(tree: Tree, zone: Zone, holds: (path: string) => boolean): Zone[] {
  const ancestors = new Set(tree.ancestorsOrSelf(zone.path).slice(1));
  return [...tree.byPath.values()].filter((d) => {
    if (d === zone || tree.admits(zone.path, d.path)) return false;
    if (ancestors.has(d)) return holds(d.path);
    if (d.parentPath === undefined) return true;
    const parent = tree.byPath.get(d.parentPath);
    return parent !== undefined && (ancestors.has(parent) || tree.admits(zone.path, parent.path));
  });
}

function unenforced(
  tree: Tree,
  zone: Zone,
  holds: (path: string) => boolean,
  base: FindingLocation,
): ValidationFinding | undefined {
  if (zone.acceptsFrom === undefined || zone.enforcedBy.length > 0) return undefined;
  const ownTrust = tree.trustZoneOf(zone.path)?.trust;
  const denied = deniedZones(tree, zone, holds)
    .sort((a, b) => cmp(a.path, b.path))
    .map((d) => {
      const trust = tree.trustZoneOf(d.path)?.trust;
      return { path: d.path, trust, direction: directionFrom(tree, trust, ownTrust) };
    });
  if (denied.length === 0) return undefined;
  const severity = denied.map((d) => SEVERITY[d.direction]).reduce((w, s) => (RANK[s] > RANK[w] ? s : w));
  const list = denied.map((d) => (d.trust === undefined ? d.path : `${d.path} (${d.trust}, ${d.direction})`)).join(', ');
  return {
    ruleId: ACCESS_RULE_UNENFORCED_ID,
    severity,
    title: 'Access rule unenforced',
    message: `Zone '${zone.path}' ${acceptsText(zone)}, but nothing enforces it; ${list} could reach it`,
    canvasId: '__root__',
    suggestion: `Add enforcedBy to zone '${zone.path}' (for example a network policy) so the allow-list is enforced.`,
    source: 'builtin-rule',
    ...base,
  };
}

function nested(tree: Tree, inner: Zone, loc: FindingLocation): ValidationFinding | undefined {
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

/**
 * Zone allow-lists for one deployment: `access-rule-unenforced` per zone whose
 * `acceptsFrom` nothing enforces, `access-rule-violated` per drawn edge from a
 * denied zone (trust crossing or not), and `trust-zone-nested`.
 */
export function checkAccessRules(
  index: ProjectIndex,
  tree: DeploymentZoneTree,
  placements: Map<string, Placement>,
  deployment: LoadedDeployment,
): ValidationFinding[] {
  const loc = { deployment: deployment.name, file: deployment.filePath };
  const holdingNodes = new Set([...placements.values()].map((p) => p.zone));
  return checkCore(index, tree, (a) => placements.get(a), (z) => holdingNodes.has(z.path), () => loc, () => loc);
}

/**
 * The same checks over a resolved view. A zone holds nodes when
 * `ZoneEntry.holdsNodes` says so; a zone node as an edge endpoint is the zone
 * itself. Findings carry the file of the canvas the zone or edge sits on.
 */
export function checkAccessRulesResolved(
  index: ProjectIndex,
  tree: ZoneTree,
  placements: Map<string, Placement>,
  file: string,
): ValidationFinding[] {
  const fileOf = (canvas: string) => index.canvases.get(canvas)?.filePath ?? file;
  return checkCore(
    index,
    tree,
    endpointLocator(tree, placements),
    (z) => tree.byPath.get(z.path)?.holdsNodes ?? false,
    (z) => {
      const entry = tree.byPath.get(z.path);
      return entry === undefined ? { file } : { file: fileOf(entry.canvas), canvasId: entry.canvas, address: entry.address };
    },
    (canvas) => ({ file: fileOf(canvas) }),
  );
}

function checkCore(
  index: ProjectIndex,
  tree: Tree,
  place: (address: string) => Placement | undefined,
  holds: (zone: Zone) => boolean,
  zoneLoc: (zone: Zone) => FindingLocation,
  edgeLoc: (canvas: string) => FindingLocation,
): ValidationFinding[] {
  const zones = [...tree.byPath.values()].sort((a, b) => cmp(a.path, b.path));
  const findings: ValidationFinding[] = [];

  for (const z of zones) {
    const f = unenforced(tree, z, (path) => holds(tree.byPath.get(path)!), zoneLoc(z));
    if (f) findings.push(f);
  }

  const edges = index.edges
    .flatMap((ie) => (ie.from === null || ie.to === null ? [] : [{ ...ie, from: ie.from, to: ie.to }]))
    .sort(
      (a, b) =>
        cmp(a.from, b.from) ||
        cmp(a.to, b.to) ||
        cmp(a.edge.from.port ?? '', b.edge.from.port ?? '') ||
        cmp(a.edge.to.port ?? '', b.edge.to.port ?? ''),
    );
  for (const e of edges) {
    if (index.inFailedCanvas(e.from) || index.inFailedCanvas(e.to)) continue;
    const pf = place(e.from);
    const pt = place(e.to);
    if (pf?.via === 'conflict' || pt?.via === 'conflict') continue;
    const toZone = pt?.zone;
    if (toZone === undefined) continue;
    const fromZone = pf?.zone;
    // The nearest zone at or above the target whose allow-list rejects the source;
    // an unplaced source is rejected by every allow-list.
    const rule = tree
      .ancestorsOrSelf(toZone)
      .find((z) => z.acceptsFrom !== undefined && (fromZone === undefined || !tree.admits(z.path, fromZone)));
    if (!rule) continue;
    const fromPort = e.edge.from.port;
    const toPort = e.edge.to.port;
    findings.push(
      integrityFinding(
        ACCESS_RULE_VIOLATED_ID,
        'error',
        `${edgeLabelOf(e.from, fromPort, e.to, toPort)} enters zone '${rule.path}', which ${acceptsText(rule)}, from ${fromZone === undefined ? 'an unplaced node' : `zone '${fromZone}'`}`,
        {
          ...edgeLoc(e.canvas),
          canvasId: e.canvas,
          address: e.from,
          edgeKey: edgeKeyOf(e.from, fromPort, e.to, toPort),
          suggestion: `Remove the edge, move a node into an admitted zone, or add the source zone to acceptsFrom on '${rule.path}'.`,
        },
      ),
    );
  }

  for (const z of zones) {
    const f = nested(tree, z, zoneLoc(z));
    if (f) findings.push(f);
  }
  return findings;
}
