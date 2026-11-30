import type { LoadedDeployment } from '@/storage/deploymentLoader';
import type { EnforcedBy, Zone } from '@/types/deploymentSchema';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';

export interface ZoneEntry {
  id: string;
  /** Ids joined by '/' from the top, e.g. 'cluster/tenant'. */
  path: string;
  parentPath?: string;
  depth: number;
  trust?: string;
  decision?: string;
  acceptsFrom?: string[];
  enforcedBy: EnforcedBy[];
  place: string[];
  type?: string;
}

export interface ZoneTree {
  byPath: Map<string, ZoneEntry>;
  /** Ids are unique per file; on duplicates the first wins. */
  byId: Map<string, ZoneEntry>;
  trustLevels: string[];
  usesTrust: boolean;
  /** Self first, then each parent up to the top. Empty for an unknown path. */
  ancestorsOrSelf(path: string): ZoneEntry[];
  /** The nearest zone at or above `path` that sets `trust`. */
  trustZoneOf(path: string): ZoneEntry | undefined;
  /** Index in `trustLevels`, -1 if undeclared. */
  levelOf(trust: string): number;
  /**
   * Whether `zonePath` accepts traffic originating in `sourceZonePath`: each
   * zone lists who may reach it, and everything else is denied. True when the
   * zone has no `acceptsFrom`, or some zone L, either listed or the zone
   * itself, is at or above the source AND the source's trust zone is undefined
   * or at or above L. So L admits its own subtree except a nested zone of a
   * different trust domain, which must itself be listed. A sibling or parent
   * zone is denied even when it shares the zone's trust level.
   * Unknown `zonePath` has no known rule, so it admits. An unknown source
   * is admitted only when the zone has no `acceptsFrom`.
   */
  admits(zonePath: string, sourceZonePath: string): boolean;
}

export function buildZoneTree(d: LoadedDeployment): { tree: ZoneTree; findings: ValidationFinding[] } {
  const byPath = new Map<string, ZoneEntry>();
  const byId = new Map<string, ZoneEntry>();
  const findings: ValidationFinding[] = [];
  const trustLevels = d.data.trustLevels ?? [];
  const loc = { deployment: d.name, file: d.filePath };

  const walk = (zones: Zone[], parentPath: string | undefined, depth: number) => {
    for (const z of zones) {
      if (byId.has(z.id)) {
        // The duplicate and its subtree are skipped so the first definition wins.
        findings.push(
          integrityFinding(
            'zone-duplicate',
            'error',
            `Zone id '${z.id}' is defined more than once in deployment '${d.name}'; the first definition wins`,
            loc,
          ),
        );
        continue;
      }
      const path = parentPath === undefined ? z.id : `${parentPath}/${z.id}`;
      const entry: ZoneEntry = {
        id: z.id,
        path,
        depth,
        enforcedBy: z.enforcedBy ?? [],
        place: z.place ?? [],
      };
      if (parentPath !== undefined) entry.parentPath = parentPath;
      if (z.trust !== undefined) entry.trust = z.trust;
      if (z.decision !== undefined) entry.decision = z.decision;
      if (z.acceptsFrom !== undefined) entry.acceptsFrom = z.acceptsFrom;
      if (z.type !== undefined) entry.type = z.type;
      byPath.set(path, entry);
      byId.set(z.id, entry);
      if (z.zones) walk(z.zones, path, depth + 1);
    }
  };
  walk(d.data.zones, undefined, 0);

  for (const e of byPath.values()) {
    if (e.trust !== undefined && !trustLevels.includes(e.trust)) {
      findings.push(
        integrityFinding(
          'trust-level-undeclared',
          'error',
          `Zone '${e.path}' has trust '${e.trust}', which is not in trustLevels`,
          loc,
        ),
      );
    }
    for (const ref of e.acceptsFrom ?? []) {
      if (!byId.has(ref)) {
        findings.push(
          integrityFinding('zone-unknown', 'error', `Zone '${e.path}' acceptsFrom unknown zone '${ref}'`, loc),
        );
      }
    }
  }
  if (d.data.default !== undefined && !byId.has(d.data.default)) {
    findings.push(
      integrityFinding('zone-unknown', 'error', `Default zone '${d.data.default}' does not exist`, loc),
    );
  }

  const ancestorsOrSelf = (path: string): ZoneEntry[] => {
    const out: ZoneEntry[] = [];
    let cur = byPath.get(path);
    while (cur) {
      out.push(cur);
      cur = cur.parentPath === undefined ? undefined : byPath.get(cur.parentPath);
    }
    return out;
  };
  const trustZoneOf = (path: string) => ancestorsOrSelf(path).find((z) => z.trust !== undefined);

  const tree: ZoneTree = {
    byPath,
    byId,
    trustLevels,
    usesTrust: [...byPath.values()].some((z) => z.trust !== undefined),
    ancestorsOrSelf,
    trustZoneOf,
    levelOf: (trust) => trustLevels.indexOf(trust),
    admits(zonePath, sourceZonePath) {
      const zone = byPath.get(zonePath);
      if (!zone?.acceptsFrom) return true;
      const chain = new Set(ancestorsOrSelf(sourceZonePath));
      const src = trustZoneOf(sourceZonePath);
      const admittedBy = (listed: ZoneEntry | undefined) =>
        listed !== undefined && chain.has(listed) && (src === undefined || ancestorsOrSelf(listed.path).includes(src));
      // The zone implicitly lists itself.
      return admittedBy(zone) || zone.acceptsFrom.some((id) => admittedBy(byId.get(id)));
    },
  };
  return { tree, findings };
}
