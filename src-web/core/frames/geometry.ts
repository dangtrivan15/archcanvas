import type { Box, FrameModel, Point, Size } from './types';

export const FRAME_PADDING = 24;
export const FRAME_LABEL_BAND = 36;
export const FRAME_RADIUS = 12;
export const EMPTY_FRAME: Size = { width: 240, height: 140 };
/** The `.arch-node` minimums, used until a node has been measured. */
export const UNMEASURED_NODE: Size = { width: 120, height: 52 };

/**
 * Rectangle of every frame, innermost first so a nested frame is complete before its parent reads it.
 * `boxes` holds non-frame nodes only; a frame member always counts as its rectangle. An origin is used
 * only by a frame with no member box. A frame with neither gets no rectangle, so one waiting for
 * placement never flashes at the empty size and adds nothing to its parent.
 */
export function frameRects(
  model: FrameModel,
  boxes: ReadonlyMap<string, Box>,
  zoneOrigins: ReadonlyMap<string, Point>,
): Map<string, Box> {
  const rects = new Map<string, Box>();
  for (const id of model.order) {
    const frame = model.frames.get(id);
    if (!frame) continue;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const member of frame.members) {
      const b = model.frames.has(member) ? rects.get(member) : boxes.get(member);
      if (!b) continue;
      left = Math.min(left, b.x);
      top = Math.min(top, b.y);
      right = Math.max(right, b.x + b.width);
      bottom = Math.max(bottom, b.y + b.height);
    }
    if (left !== Infinity) {
      rects.set(id, {
        x: left - FRAME_PADDING,
        y: top - FRAME_LABEL_BAND,
        width: right - left + 2 * FRAME_PADDING,
        height: bottom - top + FRAME_LABEL_BAND + FRAME_PADDING,
      });
      continue;
    }
    const origin = zoneOrigins.get(id);
    if (origin) rects.set(id, { x: origin.x, y: origin.y, ...EMPTY_FRAME });
  }
  return rects;
}
