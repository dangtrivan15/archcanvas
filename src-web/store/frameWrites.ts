import type { EngineResult } from '@/core/graph/types';
import type { Box, FrameModel, MembershipChange, Point } from '@/core/frames/types';
import { UNMEASURED_NODE, frameRects } from '@/core/frames/geometry';
import { resolvePushes } from '@/core/frames/push';
import { membershipAfterDrop } from '@/core/frames/drop';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';
import { getCombined, viewOf } from './combinedCanvas';
import { getFrameModel } from './frameModel';
import { useFileStore } from './fileStore';
import { ensureOwnPatch, useGraphStore } from './graphStore';
import { useHistoryStore } from './historyStore';
import { useNodeSizeStore } from './nodeSizeStore';
import { usePlacementStore } from './placementStore';
import type { ZoneDialogRow } from './zoneDialogStore';

/**
 * Each non-frame node's box and each empty frame's origin, where the canvas draws them now: a
 * pushed spot, else the stored position, else the auto-placed spot. A node with none isn't drawn.
 */
export function displayedBoxes(
  canvasId: string,
  model: FrameModel,
): { boxes: Map<string, Box>; zoneOrigins: Map<string, Point> } {
  const { pushed, displayed } = usePlacementStore.getState();
  const shownPushed = pushed.get(canvasId);
  const shownPlaced = displayed.get(canvasId);
  const sizes = useNodeSizeStore.getState().sizes.get(canvasId);
  const boxes = new Map<string, Box>();
  const zoneOrigins = new Map<string, Point>();
  for (const n of viewOf(canvasId)?.nodes ?? []) {
    const at = shownPushed?.get(n.id) ?? n.position ?? shownPlaced?.get(n.id);
    if (!at) continue;
    const zone = model.frames.get(n.id);
    if (!zone) boxes.set(n.id, { x: at.x, y: at.y, ...(sizes?.get(n.id) ?? UNMEASURED_NODE) });
    // A zone's own spot counts only while it lists no members, as on screen.
    else if (zone.members.length === 0) zoneOrigins.set(n.id, { x: at.x, y: at.y });
  }
  return { boxes, zoneOrigins };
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

const plus = (p: Point, delta: Point): Point => ({ x: p.x + delta.x, y: p.y + delta.y });

/** Each of `points` moved by `delta`. */
export function movedBy(points: Iterable<[string, Point]>, delta: Point): Map<string, Point> {
  return new Map([...points].map(([id, p]) => [id, plus(p, delta)]));
}

/**
 * What a drag that ended at `dragged` writes, judged against the frames as they were drawn before
 * it. A dragged frame takes its members along by its own move. They are judged where they land too:
 * travelling with their zone they keep their membership, and a descendant is never a drop target,
 * so a frame drag never lands in its own child. `refused`: a zone dropped into its own descendant
 * (only a drag that leaves the descendant behind), so nothing may be written.
 */
export function dropOutcome(
  canvasId: string,
  model: FrameModel,
  dragged: ReadonlyMap<string, Point>,
): { positions: Map<string, Point>; changes: MembershipChange[]; refused: boolean } {
  const { boxes, zoneOrigins } = displayedBoxes(canvasId, model);
  const rects = frameRects(model, boxes, zoneOrigins);
  const dropped = new Map<string, Box>();
  const positions = new Map(dragged);
  for (const [id, p] of dragged) {
    // A frame node sits at its rectangle's corner, so a dragged frame keeps its rectangle's size.
    const rect = rects.get(id);
    const { width, height } = rect ?? boxes.get(id) ?? UNMEASURED_NODE;
    dropped.set(id, { x: p.x, y: p.y, width, height });
    if (!rect || !model.frames.get(id)?.members.length) continue;

    // A member dragged itself is judged and written where it was dropped; one not drawn has nowhere
    // to move from. A zone with members has no position of its own, only its rectangle.
    const delta = { x: p.x - rect.x, y: p.y - rect.y };
    for (const m of frameMemberIds(model, id)) {
      if (dragged.has(m)) continue;
      const box = rects.get(m) ?? boxes.get(m);
      if (box) dropped.set(m, { ...box, ...plus(box, delta) });
      const from = boxes.get(m) ?? zoneOrigins.get(m);
      if (from) positions.set(m, plus(from, delta));
    }
  }
  return { positions, ...membershipAfterDrop(model, rects, dropped) };
}

/** One dialog row per change: the node, the zone it leaves and joins, and the trust it ends up under. */
export function describeChanges(
  canvasId: string,
  model: FrameModel,
  changes: readonly MembershipChange[],
): ZoneDialogRow[] {
  const nodes = new Map((viewOf(canvasId)?.nodes ?? []).map((n) => [n.id, n]));
  const nameOf = (id: string) => {
    const n = nodes.get(id);
    return (n && 'displayName' in n && n.displayName) || id;
  };
  // Outside every frame a node is in the zone the canvas label names (the root's `default`, or the
  // zone round this subsystem), when there is one.
  const zoneName = (id: string | undefined) =>
    id === undefined ? (model.label?.zoneName ?? 'No zone') : (model.frames.get(id)?.displayName ?? id);
  const trustIn = (id: string | undefined) =>
    id === undefined ? model.label?.trust : model.frames.get(id)?.effectiveTrust;

  return changes.map(({ nodeId, from, to }) => {
    const zone = model.frames.get(nodeId);
    // A zone that sets its own trust keeps it wherever it goes.
    const own = zone?.setsTrust ? zone.trust : undefined;
    const row: ZoneDialogRow = { nodeId, nodeName: nameOf(nodeId), fromName: zoneName(from), toName: zoneName(to) };
    const before = own ?? trustIn(from);
    const after = own ?? trustIn(to);
    if (before !== undefined) row.trustBefore = before;
    if (after !== undefined) row.trustAfter = after;
    return row;
  });
}

/** Nodes of the canvas whose position and membership belong to the base. */
function baseOwnedIds(canvasId: string): Set<string> {
  const project = useFileStore.getState().project;
  if (!project) return new Set();
  const combined = getCombined(canvasId);
  return new Set(
    (viewOf(canvasId)?.nodes ?? []).filter((n) => isBaseOwnedEntry(project, canvasId, n, combined)).map((n) => n.id),
  );
}

function unchanged(canvasId: string): EngineResult {
  const data = useFileStore.getState().getCanvas(canvasId)?.data ?? viewOf(canvasId);
  if (!data) return { ok: false, error: { code: 'CANVAS_NOT_FOUND', canvasId } };
  return { ok: true, data, patches: [], inversePatches: [], warnings: [] };
}

/**
 * The one writer for this project's own moves on a canvas with frames. One undo step holds the
 * membership changes and positions, the screen-only pushes the move doesn't overwrite, and the
 * pushes that keep non-members out of the frames as they are after the move. Base-owned nodes, and
 * zones with members (drawn round their members), are left out rather than refused.
 * With nothing to move it still writes what the frames now cover.
 */
export function commitMoves(
  canvasId: string,
  positions: ReadonlyMap<string, Point>,
  changes: readonly MembershipChange[] = [],
): EngineResult {
  const model = getFrameModel(canvasId);
  const baseIds = baseOwnedIds(canvasId);
  const joined = new Set(changes.flatMap((ch) => (ch.to === undefined ? [] : [ch.to])));
  const hasMembers = (id: string) => (model?.frames.get(id)?.members.length ?? 0) > 0 || joined.has(id);
  const writable = (id: string) => !baseIds.has(id) && !hasMembers(id);
  const moves = new Map([...positions].filter(([id]) => writable(id)));

  // Before the batch, which holds one canvas: a first edit in a base subsystem also writes its parent.
  // Nothing to move means nothing a canvas without a patch could take, so no patch file is made for it.
  if (moves.size > 0 || changes.length > 0) {
    const refused = ensureOwnPatch(canvasId);
    if (refused) return refused;
  }

  const graph = useGraphStore.getState();
  const placement = usePlacementStore.getState();
  const history = useHistoryStore.getState();
  history.beginBatch();
  try {
    // The first position write clears the pushed spots, so they are taken now and written below.
    const kept = placement.pushed.get(canvasId) ?? new Map<string, Point>();
    placement.setPushed(canvasId, new Map());

    let last: EngineResult | undefined;
    if (changes.length > 0) {
      last = graph.setMembership(canvasId, changes, moves);
    } else {
      for (const [id, p] of moves) {
        last = graph.updateNodePosition(canvasId, id, p);
        if (!last.ok) break;
      }
    }
    if (last && !last.ok) {
      placement.setPushed(canvasId, kept);
      return last;
    }

    const write = (id: string, p: Point) => {
      const result = graph.updateNodePosition(canvasId, id, p);
      if (result.ok) last = result;
    };
    for (const [id, p] of kept) if (!moves.has(id) && writable(id)) write(id, p);

    // Read again: the frames are the ones the move just made.
    const after = getFrameModel(canvasId);
    if (after) {
      const { boxes, zoneOrigins } = displayedBoxes(canvasId, after);
      for (const [id, p] of resolvePushes(after, boxes, zoneOrigins, baseIds)) write(id, p);
    }
    return last ?? unchanged(canvasId);
  } finally {
    history.commitBatch();
  }
}
