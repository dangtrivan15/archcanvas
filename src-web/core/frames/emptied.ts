import type { Canvas, Node } from '@/types';
import type { Box, FrameModel, Point } from './types';

/**
 * What a canvas last showed of one frame zone. A zone with members has no position of its own, and
 * one stored before zones were frames is somewhere else entirely. So a zone that loses its last
 * member (moved out, deleted, undone, or edited away on disk) would jump to that old spot or to a
 * placement below everything. Remembering where its frame was keeps it in place, but only when its
 * stored position is the stale one: a position the canvas already showed it at, or one that changed
 * as it emptied, is where it belongs.
 */
export interface FrameMemory {
  /**
   * The last time it was drawn round members: its frame's top-left, and its stored position then.
   * `fill` is the corner it was first drawn at since it was last empty, so a later frame move shows.
   */
  framed?: { corner: Point; stored?: Point; fill: Point };
  /** Stored positions (`x,y`) it was drawn at as an empty frame this session. */
  seen?: ReadonlySet<string>;
  /** It lost its last member while stored at `stored`, and is drawn at `at` instead. */
  emptied?: { at: Point; stored?: Point };
}

const xy = (p: { x: number; y: number } | undefined): Point | undefined => (p ? { x: p.x, y: p.y } : undefined);
const keyOf = (p: Point) => `${p.x},${p.y}`;
const samePoint = (a: Point | undefined, b: Point | undefined) =>
  a === undefined || b === undefined ? a === b : a.x === b.x && a.y === b.y;

/** Where a frame zone with no members is drawn instead of at its stored position; undefined: there. */
function spotOf(m: FrameMemory | undefined, stored: Point | undefined): Point | undefined {
  // Its emptying is settled: the spot holds while it is stored where it was then (an Undo of the pin).
  if (m?.emptied) return samePoint(stored, m.emptied.stored) ? m.emptied.at : undefined;
  if (!m?.framed) return undefined;
  // It has just emptied. The canvas already showed it at this stored position: it goes back there,
  // unless its frame has moved since it was filled (a frame drag, Auto Layout): the corner is the newer spot.
  if (stored && m.seen?.has(keyOf(stored)) && samePoint(m.framed.corner, m.framed.fill)) return undefined;
  // The position changed as it emptied (an edit on disk, or a Move that saved the corner): it wins.
  // Unchanged, it is the stale one from before it had members, or missing: the corner wins.
  return samePoint(stored, m.framed.stored) ? m.framed.corner : undefined;
}

/**
 * Where each frame zone that has lost its last member is drawn: where its frame last was, while
 * its stored position is still the stale one it had then, so an Undo of the write that saved the
 * spot keeps it there. Moving the empty frame stores another position, which then wins. A zone
 * this memory never saw with members gets no spot.
 */
export function emptiedSpots(
  model: FrameModel,
  nodes: readonly Node[],
  memory: ReadonlyMap<string, FrameMemory> | undefined,
): Map<string, Point> {
  const spots = new Map<string, Point>();
  if (!memory) return spots;
  for (const n of nodes) {
    if (model.frames.get(n.id)?.members.length !== 0) continue;
    const spot = spotOf(memory.get(n.id), xy(n.position));
    if (spot) spots.set(n.id, spot);
  }
  return spots;
}

/**
 * `memory` after a render that drew the frames at `rects`, from the stored `nodes`. A zone with
 * members remembers its frame's corner and its stored position; one that has just lost them settles
 * where it goes (`spotOf`); an empty one drawn at its stored position remembers that position. What
 * the canvas showed it at survives a fill. A zone not on the canvas keeps what it had, for an Undo
 * that brings it back.
 */
export function rememberFrames(
  model: FrameModel,
  nodes: readonly Node[],
  rects: ReadonlyMap<string, Box>,
  memory: ReadonlyMap<string, FrameMemory>,
): Map<string, FrameMemory> {
  const next = new Map(memory);
  for (const n of nodes) {
    const zone = model.frames.get(n.id);
    if (!zone) continue;
    const m = memory.get(n.id);
    const stored = xy(n.position);
    const seen = m?.seen && { seen: m.seen };
    if (zone.members.length > 0) {
      // Members not drawn yet: it keeps what it had until its frame has a rectangle.
      const rect = rects.get(n.id);
      if (rect) {
        const corner = { x: rect.x, y: rect.y };
        next.set(n.id, { framed: { corner, fill: m?.framed?.fill ?? corner, ...(stored && { stored }) }, ...seen });
      }
      continue;
    }
    const spot = spotOf(m, stored);
    if (spot) {
      if (!m?.emptied) next.set(n.id, { emptied: { at: spot, ...(stored && { stored }) }, ...seen });
      continue;
    }
    // Drawn from its own stored position (or placed): its emptying, if any, is settled.
    const all = stored && !m?.seen?.has(keyOf(stored)) ? new Set([...(m?.seen ?? []), keyOf(stored)]) : m?.seen;
    const kept: FrameMemory = { ...(m?.emptied && { emptied: m.emptied }), ...(all && { seen: all }) };
    if (kept.emptied || kept.seen) next.set(n.id, kept);
    else next.delete(n.id);
  }
  return next;
}

/** `canvas` with each node in `spots` drawn there rather than at its own position; `canvas` itself when there are none. */
export function atSpots(canvas: Canvas, spots: ReadonlyMap<string, Point>): Canvas;
export function atSpots(canvas: Canvas | undefined, spots: ReadonlyMap<string, Point>): Canvas | undefined;
export function atSpots(canvas: Canvas | undefined, spots: ReadonlyMap<string, Point>): Canvas | undefined {
  if (!canvas || spots.size === 0) return canvas;
  return {
    ...canvas,
    nodes: (canvas.nodes ?? []).map((n) => {
      const at = spots.get(n.id);
      return at ? { ...n, position: { ...n.position, x: at.x, y: at.y } } : n;
    }),
  };
}
