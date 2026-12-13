import { frameRects } from './geometry';
import type { Box, FrameModel, Point } from './types';

export const PUSH_GAP = 16;
export const PUSH_MAX_ROUNDS = 8;

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Every id a frame holds, through nested frames. */
function deepMembers(model: FrameModel): Map<string, Set<string>> {
  const deep = new Map<string, Set<string>>();
  const visit = (id: string, seen: Set<string>): Set<string> => {
    const known = deep.get(id);
    if (known) return known;
    const out = new Set<string>();
    deep.set(id, out);
    for (const member of model.frames.get(id)?.members ?? []) {
      out.add(member);
      if (model.frames.has(member) && !seen.has(member)) {
        seen.add(member);
        for (const inner of visit(member, seen)) out.add(inner);
      }
    }
    return out;
  };
  for (const id of [...model.frames.keys()].sort()) visit(id, new Set([id]));
  return deep;
}

/**
 * Screen positions that keep non-members out of frames. Pushes are hierarchical: each unit (a
 * non-frame node, or a frame with its members as one box) leaves only the frames beside it, those
 * with the same enclosing frame (or, at the top, the other top-level frames). A member never leaves
 * its own frame to dodge one outside it; its frame moves instead, as one unit. Rectangles nest, so
 * this covers every overlap, and is recomputed after every move, since a push can grow a frame.
 * The exit is the shortest that lands in no frame the unit isn't part of, beside it or not.
 * Units holding an id in `first` (moved or created by the write) go first in each round, so of two
 * overlapping frames the one that moved is the one pushed. Otherwise units go in id order. Rounds are
 * bounded, so the result is deterministic and always ends.
 * Returns new top-lefts of moved non-frame nodes and the origin of a pushed empty frame.
 */
export function resolvePushes(
  model: FrameModel,
  boxes: ReadonlyMap<string, Box>,
  zoneOrigins: ReadonlyMap<string, Point>,
  fixed: ReadonlySet<string> = new Set(),
  first: ReadonlySet<string> = new Set(),
): Map<string, Point> {
  const cur = new Map(boxes);
  const origins = new Map(zoneOrigins);
  const deep = deepMembers(model);
  const frameIds = [...model.frames.keys()].sort();

  const initial = frameRects(model, cur, origins);
  const units = [...cur.keys(), ...frameIds.filter((id) => initial.has(id))].sort();

  const blocked = (id: string): boolean => fixed.has(id) || model.conflicts.has(id);
  const movable = units.filter((id) => {
    if (blocked(id)) return false;
    return ![...(deep.get(id) ?? [])].some(blocked);
  });
  const leads = (id: string): boolean => first.has(id) || [...(deep.get(id) ?? [])].some((m) => first.has(m));
  const ordered = [...movable.filter(leads), ...movable.filter((id) => !leads(id))];

  // The frame a unit sits in: a frame's parent, else the innermost frame listing the node.
  const depthOf = (id: string) => model.frames.get(id)?.depth ?? 0;
  const parentOf = (id: string): string | undefined =>
    model.frames.has(id)
      ? model.frames.get(id)!.parent
      : (model.memberOf.get(id) ?? []).reduce<string | undefined>(
          (best, h) => (best === undefined || depthOf(h) > depthOf(best) ? h : best),
          undefined,
        );

  // Frames whose rectangle came from their origin, because no member has a box.
  const usesOrigin = (id: string, rects: Map<string, Box>): boolean =>
    !(model.frames.get(id)?.members ?? []).some((m) => (model.frames.has(m) ? rects.has(m) : cur.has(m)));
  const originFrames = new Set(frameIds.filter((id) => usesOrigin(id, initial) && origins.has(id)));

  for (let round = 0; round < PUSH_MAX_ROUNDS; round++) {
    let moved = false;
    for (const id of ordered) {
      const rects = frameRects(model, cur, origins);
      const isFrame = model.frames.has(id);
      const self = isFrame ? rects.get(id) : cur.get(id);
      if (!self) continue;

      const inside = deep.get(id) ?? new Set<string>();
      // Every frame but the unit itself, its ancestors and its descendants.
      const foreign = frameIds.filter((f) => f !== id && !deep.get(f)?.has(id) && !inside.has(f) && rects.has(f));
      const parent = parentOf(id);
      const siblings = foreign.filter((f) => model.frames.get(f)!.parent === parent);
      const hits = siblings.filter((f) => overlaps(self, rects.get(f)!));
      if (hits.length === 0) continue;

      let best: { dx: number; dy: number; dist: number; dir: number; frame: string } | undefined;
      for (const f of hits) {
        const r = rects.get(f)!;
        // Exit order (right, down, left, up) is the tie-break between equally short moves.
        const moves = [
          { dx: r.x + r.width + PUSH_GAP - self.x, dy: 0 },
          { dx: 0, dy: r.y + r.height + PUSH_GAP - self.y },
          { dx: r.x - PUSH_GAP - self.width - self.x, dy: 0 },
          { dx: 0, dy: r.y - PUSH_GAP - self.height - self.y },
        ];
        moves.forEach((m, dir) => {
          const landed = { ...self, x: self.x + m.dx, y: self.y + m.dy };
          if (foreign.some((o) => overlaps(landed, rects.get(o)!))) return;
          const cand = { ...m, dist: Math.abs(m.dx) + Math.abs(m.dy), dir, frame: f };
          if (
            !best ||
            cand.dist < best.dist ||
            (cand.dist === best.dist && (cand.dir < best.dir || (cand.dir === best.dir && cand.frame < best.frame)))
          ) {
            best = cand;
          }
        });
      }
      if (!best) continue;

      const shift = (key: string) => {
        const b = cur.get(key);
        if (b) cur.set(key, { ...b, x: b.x + best!.dx, y: b.y + best!.dy });
        const o = origins.get(key);
        if (o && model.frames.has(key) && originFrames.has(key)) {
          origins.set(key, { x: o.x + best!.dx, y: o.y + best!.dy });
        }
      };
      shift(id);
      for (const member of inside) shift(member);
      moved = true;
    }
    if (!moved) break;
  }

  const result = new Map<string, Point>();
  for (const [id, b] of cur) {
    const before = boxes.get(id);
    if (before && (before.x !== b.x || before.y !== b.y)) result.set(id, { x: b.x, y: b.y });
  }
  for (const id of originFrames) {
    const before = zoneOrigins.get(id)!;
    const now = origins.get(id)!;
    if (before.x !== now.x || before.y !== now.y) result.set(id, now);
  }
  return result;
}
