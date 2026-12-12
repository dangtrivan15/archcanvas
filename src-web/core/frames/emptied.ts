import type { Canvas, Node } from '@/types';
import type { Box, FrameModel, Point } from './types';

/**
 * What a canvas last showed of one frame zone. A zone with members has no position of its own, and
 * one stored before zones were frames is somewhere else entirely. So a zone that loses its last
 * member (moved out, deleted, undone, or edited away on disk) would jump to that old spot or to a
 * placement below everything. Remembering where its frame was keeps it in place.
 */
export interface FrameMemory {
  /** Top-left of its frame the last time it was drawn round members. */
  corner?: Point;
  /** Once it has lost its last member: where it is drawn, and its stored position at that moment. */
  emptied?: { at: Point; stored?: Point };
}

const xy = (p: { x: number; y: number } | undefined): Point | undefined => (p ? { x: p.x, y: p.y } : undefined);
const samePoint = (a: Point | undefined, b: Point | undefined) =>
  a === undefined || b === undefined ? a === b : a.x === b.x && a.y === b.y;

/**
 * Where each frame zone that has lost its last member is drawn: where its frame last was. That
 * holds while its stored position is still the one it had when it lost them, so an Undo of the
 * write that saved the spot keeps it there; moving the empty frame stores another position, which
 * then wins. A zone this memory never saw with members gets no spot.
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
    const m = memory.get(n.id);
    const emptied = m?.emptied ?? (m?.corner && { at: m.corner, stored: xy(n.position) });
    if (emptied && samePoint(xy(n.position), emptied.stored)) spots.set(n.id, emptied.at);
  }
  return spots;
}

/**
 * `memory` after a render that drew the frames at `rects`. A zone with members remembers its
 * frame's corner; one that has just lost them keeps that corner as its spot. A zone not on the
 * canvas keeps what it had, for an Undo that brings it back.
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
    if (zone.members.length > 0) {
      // Members not drawn yet: it keeps what it had until its frame has a rectangle.
      const rect = rects.get(n.id);
      if (rect) next.set(n.id, { corner: { x: rect.x, y: rect.y } });
      continue;
    }
    if (!m?.emptied && m?.corner) {
      const stored = xy(n.position);
      next.set(n.id, { emptied: { at: m.corner, ...(stored && { stored }) } });
    }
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
