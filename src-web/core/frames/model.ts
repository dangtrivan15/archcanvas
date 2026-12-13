import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildZoneTree, type ZoneEntry } from '@/core/overlay/zones';
import { resolvePlacements } from '@/core/overlay/placement';
import { canvasNameOf } from '@/core/overlay/address';
import { ROOT_CANVAS_KEY, type ResolvedProject } from '@/storage/fileResolver';
import { isZoneNode, type Node } from '@/types';
import type { FrameModel, FrameZone, OutsideZone } from './types';

const nameOfNode = (n: Node): string | undefined => ('displayName' in n ? n.displayName : undefined);
const typeOf = (n: Node): string | undefined => ('type' in n && typeof n.type === 'string' ? n.type : undefined);

/**
 * Whether `n` is drawn as a frame: a zone, or a node of a `zone/` type (so a new vendor zone with no
 * members is an empty frame to drop into). Never a ref node: it stands for a whole canvas, so it
 * keeps its box.
 */
export function isFrameCandidate(n: Node): boolean {
  if ('ref' in n && n.ref) return false;
  return isZoneNode(n) || (typeOf(n)?.startsWith('zone/') ?? false);
}

/**
 * Everything a zone's frame is drawn round: its members, nested zones' members included, in
 * pre-order and file order. Never `zoneId` itself, and each id once even where `contains` loops.
 */
export function frameMemberIds(model: FrameModel, zoneId: string): string[] {
  const seen = new Set([zoneId]);
  const out: string[] = [];
  const visit = (id: string) => {
    for (const m of model.frames.get(id)?.members ?? []) {
      if (seen.has(m)) continue;
      seen.add(m);
      out.push(m);
      visit(m);
    }
  };
  visit(zoneId);
  return out;
}

/**
 * Everything a canvas needs to draw its zones as frames: which zones are frames,
 * what each encloses, nesting, trust and conflicts. Membership, nesting and trust
 * are read from the overlay functions the CLI validates with, never re-derived.
 */
export function buildFrameModel(project: ResolvedProject, canvasId: string): FrameModel {
  const loaded = project.canvases.get(canvasId);
  if (!loaded) return { frames: new Map(), order: [], memberOf: new Map(), conflicts: new Set() };

  const index = buildProjectIndex(project);
  const { tree } = buildZoneTree(index, project.root.data, project.root.filePath);
  const { placements } = resolvePlacements(index, tree);
  const canvas = canvasNameOf(loaded.filePath);
  const nodes = loaded.data.nodes ?? [];
  const addressOf = (id: string) => `${canvas}:${id}`;

  // A zone that lost to an earlier duplicate id is never a frame.
  const frameNodes = nodes.filter((n) => {
    if (!isFrameCandidate(n)) return false;
    const owner = tree.byId.get(n.id);
    return owner ? owner.address === addressOf(n.id) : !isZoneNode(n);
  });
  const frameIds = new Set(frameNodes.map((n) => n.id));

  const listed = new Map<string, string[]>();
  for (const n of frameNodes) {
    const ids = new Set((n.contains ?? []).filter((id) => id !== n.id && index.nodes.has(addressOf(id))));
    listed.set(n.id, [...ids]);
  }

  const parentOf = new Map<string, string>();
  for (const n of frameNodes) {
    const entry = tree.byId.get(n.id);
    const inTree = entry?.address === addressOf(n.id);
    let parent: string | undefined;
    if (inTree && entry.parentPath !== undefined) {
      const p = tree.byPath.get(entry.parentPath);
      if (p && p.canvas === canvas && frameIds.has(p.id) && listed.get(p.id)!.includes(n.id)) parent = p.id;
    } else if (!inTree) {
      parent = frameNodes.find((o) => listed.get(o.id)!.includes(n.id))?.id;
    }
    if (parent !== undefined) parentOf.set(n.id, parent);
  }

  const depthOf = (id: string): number => {
    let depth = 0;
    const seen = new Set([id]);
    for (let p = parentOf.get(id); p !== undefined && !seen.has(p); p = parentOf.get(p)) {
      seen.add(p);
      depth++;
    }
    return depth;
  };
  const isAncestor = (ancestor: string, of: string) => {
    for (let p = parentOf.get(of); p !== undefined; p = parentOf.get(p)) if (p === ancestor) return true;
    return false;
  };

  const frames = new Map<string, FrameZone>();
  const memberOf = new Map<string, string[]>();
  const conflicts = new Set<string>();
  for (const n of frameNodes) {
    const entry = tree.byId.get(n.id);
    const path = entry?.address === addressOf(n.id) ? entry.path : placements.get(addressOf(n.id))?.zone;
    const effectiveTrust = path === undefined ? undefined : tree.trustZoneOf(path)?.trust;
    const members = listed.get(n.id)!.filter((id) => !frameIds.has(id) || parentOf.get(id) === n.id);
    const zone: FrameZone = {
      id: n.id,
      displayName: nameOfNode(n) ?? n.id,
      members,
      depth: depthOf(n.id),
      setsTrust: n.trust != null,
    };
    const type = typeOf(n);
    if (type !== undefined) zone.type = type;
    const parent = parentOf.get(n.id);
    if (parent !== undefined) zone.parent = parent;
    if (n.trust != null) zone.trust = n.trust;
    if (effectiveTrust !== undefined) zone.effectiveTrust = effectiveTrust;
    frames.set(n.id, zone);
    for (const id of members) memberOf.set(id, [...(memberOf.get(id) ?? []), n.id]);
    // A frame two others list is drawn in its tree parent; the other lister disputes it.
    for (const id of listed.get(n.id)!) {
      if (frameIds.has(id) && parentOf.get(id) !== n.id && !isAncestor(id, n.id)) conflicts.add(id);
    }
  }
  for (const n of nodes) {
    if (frameIds.has(n.id) || !memberOf.has(n.id)) continue;
    if (placements.get(addressOf(n.id))?.via === 'conflict') conflicts.add(n.id);
  }

  const order = [...frames.keys()]
    .map((id, i) => ({ id, i, depth: frames.get(id)!.depth }))
    .sort((a, b) => b.depth - a.depth || a.i - b.i)
    .map((e) => e.id);

  const model: FrameModel = { frames, order, memberOf, conflicts };

  const nameOf = (z: ZoneEntry): string => {
    const entry = index.nodes.get(z.address);
    // A subsystem that is itself a zone goes by the name its canvas shows.
    const childName = entry?.childCanvas ? index.canvases.get(entry.childCanvas)?.loaded.data.displayName : undefined;
    return childName ?? (entry && nameOfNode(entry.node)) ?? z.id;
  };
  const outsideOf = (z: ZoneEntry): OutsideZone => {
    const outside: OutsideZone = { zoneName: nameOf(z) };
    const trust = tree.trustZoneOf(z.path)?.trust;
    if (trust !== undefined) outside.trust = trust;
    return outside;
  };

  if (canvasId === ROOT_CANVAS_KEY) {
    const z = tree.defaultPath === undefined ? undefined : tree.byPath.get(tree.defaultPath);
    if (z) {
      model.outside = outsideOf(z);
      // The label explains nodes on screen, so it shows only while one of them is in `default`.
      const defaulted = nodes.some((n) => placements.get(addressOf(n.id))?.via === 'default');
      if (defaulted) model.label = { kind: 'outside-frames', ...model.outside };
    }
  } else {
    const parents = index.canvases.get(canvas)?.parents ?? [];
    const p = parents.find((e) => e.refNodeId === canvasId) ?? parents[0];
    const path = p && placements.get(`${p.canvas}:${p.refNodeId}`)?.zone;
    const z = path === undefined ? undefined : tree.byPath.get(path);
    if (z) {
      model.outside = outsideOf(z);
      model.label = { kind: 'in-zone', ...model.outside };
    }
  }
  return model;
}
