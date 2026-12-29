import type { Viewport } from '@xyflow/react';
import type { EngineResult } from '@/core/graph/types';
import type { Box, FrameModel, MembershipChange, Point, Size } from '@/core/frames/types';
import { EMPTY_FRAME, UNMEASURED_NODE, frameRects } from '@/core/frames/geometry';
import { resolvePushes } from '@/core/frames/push';
import { frameAt, membershipAfterDrop } from '@/core/frames/drop';
import { frameMemberIds, isFrameCandidate } from '@/core/frames/model';
import { patchCheckNewId } from '@/core/graph/patchEdit';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';
import type { Edge, Node } from '@/types';
import { viewportDuration } from '@/lib/motion';
import type { Session } from '@/session';
import { getCombined, viewOf } from './combinedCanvas';
import { getFrameModel } from './frameModel';
import { ensureOwnPatch } from './graphStore';
import { writeRefusalText } from './writeRefusal';
import type { ZoneDialogAnswer, ZoneDialogRequest, ZoneDialogRow } from './zoneDialogStore';

/** Shows why a canvas write was refused, or clears the pill once a write has gone through. */
export function noteWrite(session: Session, result: EngineResult | null, wrote: boolean): void {
  const text = result && writeRefusalText(result);
  if (text) session.canvas.getState().setWriteError(text);
  else if (wrote) session.canvas.getState().setWriteError(null);
}

/**
 * Writes a finished drag and reports it: true when the canvas changed. A refusal sets the "Not
 * saved" pill; a write that changed the canvas clears it.
 */
export function commitDrop(
  session: Session,
  canvasId: string,
  positions: ReadonlyMap<string, Point>,
  changes?: readonly MembershipChange[],
): boolean {
  const before = session.file.getState().getCanvas(canvasId)?.data;
  const result = commitMoves(session, canvasId, positions, changes);
  const wrote = result.ok && session.file.getState().getCanvas(canvasId)?.data !== before;
  noteWrite(session, result, wrote);
  return wrote;
}

/**
 * Each non-frame node's box and each empty frame's origin, where the canvas draws them now: a
 * pushed spot, else the stored position, else the auto-placed spot. A node with none isn't drawn.
 */
export function displayedBoxes(
  session: Session,
  canvasId: string,
  model: FrameModel,
): { boxes: Map<string, Box>; zoneOrigins: Map<string, Point> } {
  const { pushed, displayed } = session.placement.getState();
  const shownPushed = pushed.get(canvasId);
  const shownPlaced = displayed.get(canvasId);
  const sizes = session.nodeSize.getState().sizes.get(canvasId);
  const boxes = new Map<string, Box>();
  const zoneOrigins = new Map<string, Point>();
  for (const n of viewOf(session, canvasId)?.nodes ?? []) {
    const at = shownPushed?.get(n.id) ?? n.position ?? shownPlaced?.get(n.id);
    if (!at) continue;
    const zone = model.frames.get(n.id);
    if (!zone) boxes.set(n.id, { x: at.x, y: at.y, ...(sizes?.get(n.id) ?? UNMEASURED_NODE) });
    // A zone's own spot counts only while it lists no members, as on screen.
    else if (zone.members.length === 0) zoneOrigins.set(n.id, { x: at.x, y: at.y });
  }
  return { boxes, zoneOrigins };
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
  session: Session,
  canvasId: string,
  model: FrameModel,
  dragged: ReadonlyMap<string, Point>,
): { positions: Map<string, Point>; changes: MembershipChange[]; refused: boolean } {
  const { boxes, zoneOrigins } = displayedBoxes(session, canvasId, model);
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
  session: Session,
  canvasId: string,
  model: FrameModel,
  changes: readonly MembershipChange[],
): ZoneDialogRow[] {
  const nodes = new Map((viewOf(session, canvasId)?.nodes ?? []).map((n) => [n.id, n]));
  const nameOf = (id: string) => {
    const n = nodes.get(id);
    return (n && 'displayName' in n && n.displayName) || id;
  };
  // Outside every frame a node is still in a zone on a subsystem canvas whose ref node sits in one.
  const zoneName = (id: string | undefined) =>
    id === undefined ? (model.outside?.zoneName ?? 'No zone') : (model.frames.get(id)?.displayName ?? id);
  const trustIn = (id: string | undefined) =>
    id === undefined ? model.outside?.trust : model.frames.get(id)?.effectiveTrust;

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

/** Each frame's rectangle where the canvas draws it now. */
function drawnRects(session: Session, canvasId: string, model: FrameModel): Map<string, Box> {
  const { boxes, zoneOrigins } = displayedBoxes(session, canvasId, model);
  return frameRects(model, boxes, zoneOrigins);
}

/** Nodes of the canvas whose position and membership belong to the base. */
function baseOwnedIds(session: Session, canvasId: string): Set<string> {
  const project = session.file.getState().project;
  if (!project) return new Set();
  const combined = getCombined(session, canvasId);
  return new Set(
    (viewOf(session, canvasId)?.nodes ?? []).filter((n) => isBaseOwnedEntry(project, canvasId, n, combined)).map((n) => n.id),
  );
}

function unchanged(session: Session, canvasId: string): EngineResult {
  const data = session.file.getState().getCanvas(canvasId)?.data ?? viewOf(session, canvasId);
  if (!data) return { ok: false, error: { code: 'CANVAS_NOT_FOUND', canvasId } };
  return { ok: true, data, patches: [], inversePatches: [], warnings: [] };
}

/**
 * The one writer for this project's own moves on a canvas with frames. One undo step holds the
 * membership changes and positions, the screen-only pushes the move doesn't overwrite, and the
 * pushes that keep non-members out of the frames as they are after the move. Base-owned nodes, and
 * zones with members (drawn round their members), are left out rather than refused. An own zone
 * the changes leave with no members is written at its frame's corner from before the move, so it
 * stays where it was drawn, saved or not.
 * With nothing to move it still writes what the frames now cover.
 * `created`: nodes the caller added in the same batch. Like the moved ones they are pushed first,
 * so they make way rather than what was already there.
 */
export function commitMoves(
  session: Session,
  canvasId: string,
  positions: ReadonlyMap<string, Point>,
  changes: readonly MembershipChange[] = [],
  created: Iterable<string> = [],
): EngineResult {
  const model = getFrameModel(session, canvasId);
  const baseIds = baseOwnedIds(session, canvasId);
  const joined = new Set(changes.flatMap((ch) => (ch.to === undefined ? [] : [ch.to])));
  const hasMembers = (id: string) => (model?.frames.get(id)?.members.length ?? 0) > 0 || joined.has(id);
  const writable = (id: string) => !baseIds.has(id) && !hasMembers(id);
  const moves = new Map([...positions].filter(([id]) => writable(id)));
  // The frames as drawn before the move (as the drop judged them), for the zones it may leave empty.
  const leaving = new Set(changes.flatMap(({ from }) => (from === undefined || baseIds.has(from) ? [] : [from])));
  const rectsBefore = model && leaving.size > 0 ? drawnRects(session, canvasId, model) : undefined;

  // Before the batch, which holds one canvas: a first edit in a base subsystem also writes its parent.
  // Nothing to move means nothing a canvas without a patch could take, so no patch file is made for it.
  if (moves.size > 0 || changes.length > 0) {
    const refused = ensureOwnPatch(session, canvasId);
    if (refused) return refused;
  }

  const graph = session.graph.getState();
  const placement = session.placement.getState();
  const history = session.history.getState();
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
    // A zone with members has no position of its own, so one the move empties is given its frame's corner.
    if (rectsBefore) {
      const now = getFrameModel(session, canvasId);
      for (const zoneId of leaving) {
        const rect = rectsBefore.get(zoneId);
        if (rect && now?.frames.get(zoneId)?.members.length === 0) write(zoneId, { x: rect.x, y: rect.y });
      }
    }
    for (const [id, p] of kept) if (!moves.has(id) && writable(id)) write(id, p);

    // Read again: the frames are the ones the move just made.
    const after = getFrameModel(session, canvasId);
    if (after) {
      const { boxes, zoneOrigins } = displayedBoxes(session, canvasId, after);
      const first = new Set([...positions.keys(), ...created]);
      for (const [id, p] of resolvePushes(after, boxes, zoneOrigins, baseIds, first)) write(id, p);
    }
    return last ?? unchanged(session, canvasId);
  } finally {
    history.commitBatch();
  }
}

/**
 * The frame each new node would land in, by its box centre, innermost first, as for a drop. Nodes a
 * new zone lists go with that zone, so only the zone is judged, by the box its new members make.
 */
function landingZones(session: Session, canvasId: string, model: FrameModel, nodes: readonly Node[]): Map<string, string> {
  const { boxes, zoneOrigins } = displayedBoxes(session, canvasId, model);
  const rects = frameRects(model, boxes, zoneOrigins);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const listed = (n: Node): string[] =>
    isFrameCandidate(n) && Array.isArray(n.contains) ? n.contains.filter((id) => byId.has(id)) : [];
  const held = new Set(nodes.flatMap(listed));

  const boxOf = (n: Node, seen: Set<string>): Box | undefined => {
    seen.add(n.id);
    if (isFrameCandidate(n)) {
      const inner = listed(n)
        .filter((id) => !seen.has(id))
        .flatMap((id) => boxOf(byId.get(id)!, seen) ?? []);
      if (inner.length > 0) {
        const left = Math.min(...inner.map((b) => b.x));
        const top = Math.min(...inner.map((b) => b.y));
        const right = Math.max(...inner.map((b) => b.x + b.width));
        const bottom = Math.max(...inner.map((b) => b.y + b.height));
        return { x: left, y: top, width: right - left, height: bottom - top };
      }
    }
    if (!n.position) return undefined;
    return { x: n.position.x, y: n.position.y, ...(isFrameCandidate(n) ? EMPTY_FRAME : UNMEASURED_NODE) };
  };

  const landing = new Map<string, string>();
  for (const n of nodes) {
    if (held.has(n.id)) continue;
    const box = boxOf(n, new Set());
    const zone = box && frameAt(model, rects, box);
    if (zone !== undefined) landing.set(n.id, zone);
  }
  return landing;
}

/** One dialog for the whole action: a row per new node that lands in a frame, and the zone it would join. */
function createRequest(model: FrameModel, nodes: readonly Node[], landing: ReadonlyMap<string, string>): ZoneDialogRequest {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rows = [...landing].map(([nodeId, zoneId]): ZoneDialogRow => {
    const n = byId.get(nodeId);
    const frame = model.frames.get(zoneId)!;
    const row: ZoneDialogRow = {
      nodeId,
      nodeName: (n && 'displayName' in n && n.displayName) || nodeId,
      fromName: '',
      toName: frame.displayName,
    };
    // A new zone that sets its own trust keeps it inside any frame.
    const trust = n?.trust ?? frame.effectiveTrust;
    if (trust !== undefined) row.trustAfter = trust;
    return row;
  });
  const zones = new Set(landing.values());
  const zoneText = zones.size === 1 ? model.frames.get([...zones][0])!.displayName : `${zones.size} zones`;
  return {
    kind: 'create',
    title: rows.length === 1 ? `Add “${rows[0].nodeName}” to ${zoneText}?` : `Add ${rows.length} new nodes to ${zoneText}?`,
    rows,
    confirmLabel: `Add to ${zoneText}`,
    declineLabel: 'Keep outside',
  };
}

/**
 * The viewport at the same zoom, moved by the least that brings `box` (flow units) and `margin`
 * (screen pixels) round it into view; null when it is already in view. A box too big for the view
 * shows its left and top edges.
 */
export function viewportToShow(vp: Viewport, size: Size, box: Box, margin = 48): Viewport | null {
  const pad = margin / vp.zoom;
  const shift = (viewStart: number, viewLength: number, start: number, length: number): number => {
    const low = start - pad;
    const high = start + length + pad;
    if (low < viewStart) return low - viewStart;
    if (high > viewStart + viewLength) return Math.min(high - (viewStart + viewLength), low - viewStart);
    return 0;
  };
  const dx = shift(-vp.x / vp.zoom, size.width / vp.zoom, box.x, box.width);
  const dy = shift(-vp.y / vp.zoom, size.height / vp.zoom, box.y, box.height);
  if (dx === 0 && dy === 0) return null;
  return { x: vp.x - dx * vp.zoom, y: vp.y - dy * vp.zoom, zoom: vp.zoom };
}

/**
 * Nodes kept outside a frame land where nobody chose, possibly off screen (a frame bigger than the
 * screen): select them, and bring the first one into view at the current zoom.
 */
function revealCreated(session: Session, canvasId: string, nodes: readonly Node[]): void {
  const shown = new Map((viewOf(session, canvasId)?.nodes ?? []).map((n) => [n.id, n]));
  const created = nodes.filter((n) => shown.has(n.id));
  if (created.length === 0) return;
  session.canvas.getState().selectNodes(created.map((n) => n.id));

  const first = created.find((n) => !isFrameCandidate(n));
  const at = first && shown.get(first.id)!.position;
  const { reactFlow: rf, canvasElement: el } = session.view;
  if (!at || !rf || !el) return;
  const { width, height } = el.getBoundingClientRect();
  // Not measured yet: it was only just created.
  const next = viewportToShow(rf.getViewport(), { width, height }, { x: at.x, y: at.y, ...UNMEASURED_NODE });
  if (next) void rf.setViewport(next, { duration: viewportDuration(300) });
}

/**
 * The one way the app creates nodes at a spot. A new node whose centre lands in a frame asks first,
 * once for the whole action: "Add to <zone>" makes it a member; "Keep outside" still creates it, pushed
 * out of every frame. Either is one undo step with the pushes. Resolves to the first refusal or
 * failure, else null; also null, with nothing written, when the dialog is dismissed.
 */
export async function createInFrames(session: Session, canvasId: string, nodes: Node[], edges: Edge[]): Promise<EngineResult | null> {
  const model = getFrameModel(session, canvasId);
  // A read-only canvas refuses the create anyway; asking first would only promise a write.
  const landing =
    model && session.canEdit(canvasId).ok
      ? landingZones(session, canvasId, model, nodes)
      : new Map<string, string>();
  let choice: ZoneDialogAnswer | undefined;
  if (model && landing.size > 0) {
    // Nothing is written before the dialog asks: any change to the canvas dismisses it.
    choice = await session.zoneDialog.getState().ask(createRequest(model, nodes, landing));
    if (choice === 'dismissed') return null;
  }

  // Before the batch, which holds one canvas, and only when at least one node can be added.
  const refused = ensureOwnPatch(session, canvasId, (ctx) => {
    if (nodes.length === 0) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: '' } };
    const clashes = nodes.map((n) => patchCheckNewId(ctx, n.id));
    return clashes.some((r) => r === null) ? null : clashes[0];
  });
  if (refused) {
    if (choice === 'confirm') noteWrite(session, refused, false);
    return refused;
  }

  const graph = session.graph.getState();
  const history = session.history.getState();
  let firstFailure: EngineResult | null = null;
  const added = new Set<string>();
  history.beginBatch();
  try {
    for (const node of nodes) {
      const result = graph.addNode(canvasId, node);
      if (result.ok) added.add(node.id);
      else firstFailure ??= result;
    }
    for (const edge of edges) {
      const result = graph.addEdge(canvasId, edge);
      if (!result.ok) firstFailure ??= result;
    }
    // Read again: the frames now hold the new nodes. With no membership change, "Keep outside" is
    // the push every own write gets: the new nodes are non-members, so they leave every frame, and
    // they go first, so a pasted zone leaves whole rather than pushing the original's nodes.
    if (added.size > 0 && getFrameModel(session, canvasId)) {
      const changes =
        choice === 'confirm'
          ? [...landing].filter(([id]) => added.has(id)).map(([nodeId, to]): MembershipChange => ({ nodeId, to }))
          : undefined;
      const result = commitMoves(session, canvasId, new Map(), changes, added);
      if (!result.ok) firstFailure ??= result;
    }
  } finally {
    history.commitBatch();
  }

  // Only a refused "Add to <zone>" is the user's to hear about; a failed push after "Keep outside" is not.
  if (choice === 'confirm') noteWrite(session, firstFailure, added.size > 0);
  else if (!firstFailure && added.size > 0) noteWrite(session, null, true);
  if (choice === 'decline') revealCreated(session, canvasId, nodes);
  return firstFailure;
}
