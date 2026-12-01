import type { EnforcedBy } from '@/types';
import { integrityFinding } from '@/core/validation/integrityFinding';
import type { ValidationFinding } from '@/core/validation/types';
import { isZoneNode, type Canvas, type Node } from '@/types';
import type { ProjectIndex } from './projectIndex';

/** A zone: a node of the resolved view with `contains` or `trust`. */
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
  type?: string;
  /** '<canvas>:<id>' */
  address: string;
  canvas: string;
  /** True when a non-zone node sits directly in it, through `contains` or through `default`. */
  holdsNodes: boolean;
}

export interface ZoneTree {
  byPath: Map<string, ZoneEntry>;
  /** Ids are unique per project; on duplicates the first wins. */
  byId: Map<string, ZoneEntry>;
  trustLevels: string[];
  usesTrust: boolean;
  /** Path of the root's `default` zone, when it names a known zone. */
  defaultPath?: string;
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
  /**
   * The closest zones holding the node at `address`: the zones listing it in
   * `contains`, else those holding its canvas's ref node, walking up the parents.
   * Distinct, in discovery order. A zone nested in another that also lists the
   * node is still returned; callers reduce to the innermost. Empty for an
   * unknown address or a node no zone holds.
   */
  containersOf(address: string): ZoneEntry[];
}

/** The lookups and `admits()` over the finished paths. */
function assembleTree(
  byPath: Map<string, ZoneEntry>,
  byId: Map<string, ZoneEntry>,
  trustLevels: string[],
  containersOf: (address: string) => ZoneEntry[],
  defaultPath?: string,
): ZoneTree {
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
    containersOf,
  };
  if (defaultPath !== undefined) tree.defaultPath = defaultPath;
  return tree;
}

/** Fields that only mean something on a zone. */
const IGNORED_OUTSIDE_ZONE = ['acceptsFrom', 'enforcedBy', 'decision'] as const;

/**
 * Builds the zone tree from containment in the resolved view. A zone is any
 * node with `contains` or `trust`, on any canvas. A zone nests under the zone
 * that lists it in `contains`; a zone with no container on its canvas nests
 * under the zone containing its subsystem's ref node, walking up the parents.
 * A top-level zone without `trust` nests under the root's `default` zone.
 */
export function buildZoneTree(
  index: ProjectIndex,
  root: Canvas,
  file: string,
): { tree: ZoneTree; findings: ValidationFinding[] } {
  const findings: ValidationFinding[] = [];
  const trustLevels = root.trustLevels ?? [];

  // Zones in canvas order, the first definition of an id winning.
  const zones = new Map<string, ZoneEntry>(); // by address
  const byId = new Map<string, ZoneEntry>();
  const nodeOf = new Map<string, Node>();
  for (const c of index.canvases.values()) {
    for (const node of c.loaded.data.nodes ?? []) {
      if (!isZoneNode(node)) continue;
      const address = `${c.name}:${node.id}`;
      if (byId.has(node.id)) {
        findings.push(
          integrityFinding(
            'zone-duplicate',
            'error',
            `Zone id '${node.id}' is defined more than once (${byId.get(node.id)!.address} and ${address}); the first definition wins`,
            { file: c.filePath, canvasId: c.name, address },
          ),
        );
        continue;
      }
      const entry: ZoneEntry = {
        id: node.id,
        path: node.id,
        depth: 0,
        enforcedBy: node.enforcedBy ?? [],
        address,
        canvas: c.name,
        holdsNodes: false,
      };
      if (node.trust !== undefined) entry.trust = node.trust;
      if (node.decision !== undefined) entry.decision = node.decision;
      if (node.acceptsFrom !== undefined) entry.acceptsFrom = node.acceptsFrom;
      if ('type' in node && node.type !== undefined) entry.type = node.type;
      zones.set(address, entry);
      byId.set(node.id, entry);
      nodeOf.set(address, node);
    }
  }

  /** The zones, kept for this canvas, that list `nodeId` in `contains`, in node order. */
  const containersOn = (canvas: string, nodeId: string): ZoneEntry[] => {
    const out: ZoneEntry[] = [];
    for (const z of zones.values()) {
      if (z.canvas === canvas && z.id !== nodeId && nodeOf.get(z.address)!.contains?.includes(nodeId)) out.push(z);
    }
    return out;
  };
  /** Zones that contain this canvas's ref node on a parent canvas, walking up past canvases that have none. */
  const inheritedContainers = (canvas: string, seen: Set<string>): ZoneEntry[] => {
    const out: ZoneEntry[] = [];
    const next = new Set(seen).add(canvas);
    for (const p of index.canvases.get(canvas)?.parents ?? []) {
      if (next.has(p.canvas)) continue;
      // A ref node that is itself a zone holds its subsystem, and is a closer parent than any zone listing it.
      const own = zones.get(`${p.canvas}:${p.refNodeId}`);
      if (own) {
        out.push(own);
        continue;
      }
      const direct = containersOn(p.canvas, p.refNodeId);
      out.push(...(direct.length > 0 ? direct : inheritedContainers(p.canvas, next)));
    }
    return out;
  };
  /** Distinct, in discovery order. */
  const distinct = (list: ZoneEntry[]) => [...new Set(list)];
  const containersOf = (canvas: string, nodeId: string): ZoneEntry[] => {
    const direct = containersOn(canvas, nodeId);
    return distinct(direct.length > 0 ? direct : inheritedContainers(canvas, new Set()));
  };

  // Nesting.
  const parentOf = new Map<ZoneEntry, ZoneEntry>();
  const reaches = (from: ZoneEntry, target: ZoneEntry): boolean => {
    for (let cur: ZoneEntry | undefined = from; cur; cur = parentOf.get(cur)) if (cur === target) return true;
    return false;
  };
  for (const z of zones.values()) {
    const parents = containersOf(z.canvas, z.id);
    if (parents.length === 0) continue;
    if (parents.length > 1) {
      findings.push(
        integrityFinding(
          'placement-conflict',
          'error',
          `Zone '${z.address}' sits in more than one zone (${parents.map((p) => p.address).join(', ')}); '${parents[0].address}' is used`,
          { file: index.canvases.get(z.canvas)!.filePath, canvasId: z.canvas, address: z.address },
        ),
      );
    }
    const chosen = parents[0];
    if (reaches(chosen, z)) {
      findings.push(
        integrityFinding(
          'placement-conflict',
          'error',
          `Zone '${z.address}' contains itself through '${chosen.address}'; it is treated as top-level`,
          { file: index.canvases.get(z.canvas)!.filePath, canvasId: z.canvas, address: z.address },
        ),
      );
      continue;
    }
    parentOf.set(z, chosen);
  }

  // Rule 4: a top-level zone without trust nests under the default zone.
  const defaultZone = root.default === undefined ? undefined : byId.get(root.default);
  if (root.default !== undefined && !defaultZone) {
    findings.push(integrityFinding('zone-unknown', 'error', `Default zone '${root.default}' does not exist`, { file }));
  }
  if (defaultZone) {
    for (const z of zones.values()) {
      if (parentOf.has(z) || z === defaultZone || z.trust !== undefined || reaches(defaultZone, z)) continue;
      parentOf.set(z, defaultZone);
    }
  }

  // Paths, parents first.
  const byPath = new Map<string, ZoneEntry>();
  const placed = new Set<ZoneEntry>();
  const place = (z: ZoneEntry) => {
    if (placed.has(z)) return;
    placed.add(z);
    const parent = parentOf.get(z);
    if (parent) {
      place(parent);
      z.parentPath = parent.path;
      z.path = `${parent.path}/${z.id}`;
      z.depth = parent.depth + 1;
    }
    byPath.set(z.path, z);
  };
  for (const z of zones.values()) place(z);

  // Membership.
  const nonZoneIn = (canvas: string, id: string) => {
    const n = index.nodes.get(`${canvas}:${id}`);
    return n !== undefined && !zones.has(n.address);
  };
  for (const z of zones.values()) {
    const c = index.canvases.get(z.canvas)!;
    for (const id of nodeOf.get(z.address)!.contains ?? []) {
      if (!index.nodes.has(`${z.canvas}:${id}`)) {
        findings.push(
          integrityFinding('zone-member-unknown', 'error', `Zone '${z.address}' contains '${id}', which is not a node on canvas '${z.canvas}'`, {
            file: c.filePath,
            canvasId: z.canvas,
            address: z.address,
          }),
        );
      } else if (nonZoneIn(z.canvas, id)) {
        z.holdsNodes = true;
      }
    }
    if (z.trust !== undefined && !trustLevels.includes(z.trust)) {
      findings.push(
        integrityFinding('trust-level-undeclared', 'error', `Zone '${z.address}' has trust '${z.trust}', which is not in trustLevels`, {
          file: c.filePath,
          canvasId: z.canvas,
          address: z.address,
        }),
      );
    }
    for (const ref of z.acceptsFrom ?? []) {
      if (!byId.has(ref)) {
        findings.push(
          integrityFinding('zone-unknown', 'error', `Zone '${z.address}' acceptsFrom unknown zone '${ref}'`, {
            file: c.filePath,
            canvasId: z.canvas,
            address: z.address,
          }),
        );
      }
    }
  }

  // Zone fields on a node that is not a zone have no effect.
  for (const n of index.nodes.values()) {
    if (isZoneNode(n.node)) continue;
    const ignored = IGNORED_OUTSIDE_ZONE.filter((f) => n.node[f] !== undefined);
    if (ignored.length === 0) continue;
    const c = index.canvases.get(n.canvas)!;
    findings.push(
      integrityFinding(
        'zone-field-ignored',
        'warning',
        `Node '${n.address}' is not a zone, so its ${ignored.join(', ')} ${ignored.length === 1 ? 'is' : 'are'} ignored. Add trust or contains to make it a zone, or remove the ${ignored.length === 1 ? 'field' : 'fields'}`,
        { file: c.filePath, canvasId: n.canvas, address: n.address },
      ),
    );
  }

  // A subsystem's uncontained nodes sit directly in the zone that holds the subsystem.
  for (const n of index.nodes.values()) {
    if (zones.has(n.address)) continue;
    const holder = containersOf(n.canvas, n.node.id)[0];
    if (holder) holder.holdsNodes = true;
  }

  // A non-zone node with no trust zone above it is caught by the default zone.
  if (defaultZone && !defaultZone.holdsNodes) {
    const trustAbove = (z: ZoneEntry | undefined) => {
      for (let cur = z; cur; cur = parentOf.get(cur)) if (cur.trust !== undefined) return true;
      return false;
    };
    for (const n of index.nodes.values()) {
      if (zones.has(n.address)) continue;
      if (!trustAbove(containersOf(n.canvas, n.node.id)[0])) {
        defaultZone.holdsNodes = true;
        break;
      }
    }
  }

  const containersAt = (address: string): ZoneEntry[] => {
    const n = index.nodes.get(address);
    return n ? containersOf(n.canvas, n.node.id) : [];
  };
  const tree = assembleTree(byPath, byId, trustLevels, containersAt, defaultZone?.path);
  return { tree, findings };
}
