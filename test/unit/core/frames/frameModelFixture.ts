import type { Box, FrameModel, FrameZone } from '@/core/frames/types';

export function box(x: number, y: number, width = 120, height = 52): Box {
  return { x, y, width, height };
}

/** Builds a FrameModel by hand: depth from the parent chain, innermost-first order, memberOf as the inverse of members. */
export function frameModelOf(
  spec: Record<string, { members: string[]; parent?: string }>,
  conflicts: string[] = [],
): FrameModel {
  const ids = Object.keys(spec);
  const depthOf = (id: string): number => {
    const parent = spec[id].parent;
    return parent === undefined ? 0 : depthOf(parent) + 1;
  };
  const frames = new Map<string, FrameZone>();
  for (const id of ids) {
    frames.set(id, {
      id,
      displayName: id,
      members: spec[id].members,
      parent: spec[id].parent,
      depth: depthOf(id),
      setsTrust: false,
    });
  }
  const order = [...ids].sort((a, b) => depthOf(b) - depthOf(a) || ids.indexOf(a) - ids.indexOf(b));
  const memberOf = new Map<string, string[]>();
  for (const id of ids) {
    for (const member of spec[id].members) {
      memberOf.set(member, [...(memberOf.get(member) ?? []), id]);
    }
  }
  return { frames, order, memberOf, conflicts: new Set(conflicts) };
}
