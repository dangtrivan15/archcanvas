import type { Box, FrameModel, MembershipChange } from './types';

/** Whether `b`'s centre is inside `r` (edges count). */
export const centreIn = (b: Box, r: Box): boolean =>
  b.x + b.width / 2 >= r.x &&
  b.x + b.width / 2 <= r.x + r.width &&
  b.y + b.height / 2 >= r.y &&
  b.y + b.height / 2 <= r.y + r.height;

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The frame itself first, then each enclosing frame outward. */
function chainOf(model: FrameModel, id: string | undefined): string[] {
  const out: string[] = [];
  for (let cur = id; cur !== undefined && !out.includes(cur); cur = model.frames.get(cur)?.parent) {
    out.push(cur);
  }
  return out;
}

/** Innermost frame whose rectangle holds the box centre (edges count); ties go to the first in `order`. */
export function frameAt(
  model: FrameModel,
  rects: ReadonlyMap<string, Box>,
  box: Box,
): string | undefined {
  let best: string | undefined;
  for (const id of model.order) {
    const rect = rects.get(id);
    if (!rect || !centreIn(box, rect)) continue;
    if (best === undefined || model.frames.get(id)!.depth > model.frames.get(best)!.depth) best = id;
  }
  return best;
}

/**
 * Membership changes after a drop, judged against the frames as they were before the drag: leaving
 * needs the whole box outside the frame (a box still overlapping it just grows the frame), entering
 * needs the centre inside, and the innermost frame wins. `dropped` must hold every node and nested
 * zone that moved; those travelling with their own zone keep their membership.
 */
export function membershipAfterDrop(
  model: FrameModel,
  rectsBefore: ReadonlyMap<string, Box>,
  dropped: ReadonlyMap<string, Box>,
): { changes: MembershipChange[]; refused: boolean } {
  for (const [id, b] of dropped) {
    if (!model.frames.has(id)) continue;
    for (const [other, frame] of model.frames) {
      if (other === id || dropped.has(other)) continue;
      const rect = rectsBefore.get(other);
      if (rect && chainOf(model, frame.parent).includes(id) && centreIn(b, rect)) {
        return { changes: [], refused: true };
      }
    }
  }

  const targets = new Map([...rectsBefore].filter(([id]) => !dropped.has(id)));
  const changes: MembershipChange[] = [];
  for (const id of [...dropped.keys()].sort()) {
    if (model.conflicts.has(id)) continue;
    const holders = model.memberOf.get(id) ?? [];
    const current = holders.reduce<string | undefined>(
      (best, h) =>
        best === undefined || (model.frames.get(h)?.depth ?? 0) > (model.frames.get(best)?.depth ?? 0)
          ? h
          : best,
      undefined,
    );
    if (chainOf(model, current).some((f) => dropped.has(f))) continue;

    const b = dropped.get(id)!;
    const target = frameAt(model, targets, b);
    if (target === current) continue;
    const entersDeeper = target !== undefined && chainOf(model, target).includes(current ?? '');
    const currentRect = current === undefined ? undefined : rectsBefore.get(current);
    if (!entersDeeper && currentRect && overlaps(b, currentRect)) continue;

    const change: MembershipChange = { nodeId: id };
    if (current !== undefined) change.from = current;
    if (target !== undefined) change.to = target;
    changes.push(change);
  }
  return { changes, refused: false };
}
