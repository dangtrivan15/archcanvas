import type { Point } from '@/core/frames/types';
import { frameRects, UNMEASURED_NODE } from '@/core/frames/geometry';
import { frameAt } from '@/core/frames/drop';
import { displayedBoxes, noteWrite } from './frameWrites';
import { getFrameModel } from './frameModel';
import { movePreview, proposeJobName, proposeNodeId } from '@/core/graph/jobEdits';
import { jobsOf, NO_TYPES } from '@/core/graph/jobs';
import { listEntries, type Appendable } from '@/types';
import type { Session } from '@/session';
import type { JobDrag } from './canvasStore';
import { viewOf } from './combinedCanvas';
import { baseJobsRefusal } from './graphStore';
import type { JobAsk, JobDialogRequest } from './jobDialogStore';
import { labelOf } from './mergeDrop';

/** Where a dragged job was let go: over a node, or over the empty canvas (a zone's frame counts as empty). */
export type JobDropTarget = { kind: 'node'; id: string } | { kind: 'pane' };

/**
 * The job dialog request that confirms moving job `job` of `fromId` to `toId`: the job's name there, and what else
 * the move does: the unused default job it replaces, and the arrows between the job and `toId` it drops.
 */
export function moveRequest(session: Session, canvasId: string, fromId: string, job: string, toId: string): JobDialogRequest {
  const canvas = viewOf(session, canvasId) ?? {};
  const preview = movePreview(canvas, fromId, job, toId, session.types.getState().registry ?? NO_TYPES);
  const target = labelOf(canvas.nodes ?? [], toId);

  const notes: string[] = [];
  if (preview.replaces) notes.push(`Replaces the unused job '${preview.replaces}'.`);
  const n = preview.dropped;
  if (n > 0) notes.push(`${n} arrow${n === 1 ? '' : 's'} between job '${job}' and '${target}' will be removed.`);

  return {
    kind: 'move',
    title: `Move job '${job}' to '${target}'?`,
    nameLabel: 'Job name',
    proposed: proposeJobName(job, preview.taken),
    taken: preview.taken,
    notes,
    confirmLabel: 'Move',
  };
}

/**
 * The job dialog request that confirms splitting job `job` of `nodeId` off into a box: the box's id, clear of every
 * id on the canvas, and the destination of the split.
 */
export function splitRequest(session: Session, canvasId: string, nodeId: string, job: string, zoneId?: string | null): JobDialogRequest {
  const nodes = viewOf(session, canvasId)?.nodes ?? [];
  const ids = nodes.map((n) => n.id);
  const zones = nodes.filter((n) => zoneId === undefined
    ? listEntries((n as { contains?: Appendable<string> }).contains).includes(nodeId)
    : n.id === zoneId);
  return {
    kind: 'split',
    title: `Make job '${job}' its own node?`,
    nameLabel: 'Node id',
    proposed: proposeNodeId(job, ids),
    taken: ids,
    notes: zoneId === null ? ['Outside all zones.'] : zones.map((zone) => `Joins zone '${labelOf(nodes, zone.id)}'.`),
    confirmLabel: 'Split',
  };
}

/**
 * What letting go of job `job` of `nodeId` over `target` does. Over another node that can do the job, it asks to
 * move the job there; over the empty canvas, to split it off into a box at `at` (flow coordinates). A node the base
 * owns has nothing asked: the refusal is shown instead. Undefined, for nothing at all: over the job's own node, over
 * a node that can't do the job, for a job the node no longer has, before the types are loaded, or on a canvas that
 * can't be written.
 */
export function jobDropAsk(
  session: Session,
  canvasId: string,
  { nodeId, job }: Pick<JobDrag, 'nodeId' | 'job'>,
  target: JobDropTarget,
  at: Point,
): JobAsk | undefined {
  if (target.kind === 'node') return moveAsk(session, canvasId, nodeId, job, target.id);
  if (!canSplit(session, canvasId, nodeId, job)) return undefined;

  const refused = baseJobsRefusal(session, canvasId, [nodeId]);
  if (refused) return { refused };
  const model = getFrameModel(session, canvasId);
  if (!model) return undefined;
  const { boxes, zoneOrigins } = displayedBoxes(session, canvasId, model);
  const rects = frameRects(model, boxes, zoneOrigins);
  const zoneId = frameAt(model, rects, { ...at, width: 0, height: 0 }) ?? null;
  return splitAsk(session, canvasId, nodeId, job, at, zoneId);
}

export function moveAsk(session: Session, canvasId: string, nodeId: string, job: string, toId: string): JobAsk | undefined {
  const registry = session.types.getState().registry;
  const canvas = viewOf(session, canvasId);
  if (!registry || !canvas || !session.canEdit(canvasId).ok) return undefined;
  if (toId === nodeId || movePreview(canvas, nodeId, job, toId, registry).refusal) return undefined;
  const refused = baseJobsRefusal(session, canvasId, [nodeId, toId]);
  if (refused) return { refused };
  return {
    request: moveRequest(session, canvasId, nodeId, job, toId),
    edit: (name) => ({ kind: 'move', fromId: nodeId, job, toId, name }),
  };
}

function canSplit(session: Session, canvasId: string, nodeId: string, job: string) {
  if (!session.types.getState().registry || !session.canEdit(canvasId).ok) return false;
  const from = viewOf(session, canvasId)?.nodes?.find((n) => n.id === nodeId);
  return from && jobsOf(from).some((j) => j.name === job);
}

/** Both dialog and edit use the same destination, even when a zone surrounds the release point. */
function splitAsk(session: Session, canvasId: string, nodeId: string, job: string, position: Point, zoneId: string | null): JobAsk {
  return {
    request: splitRequest(session, canvasId, nodeId, job, zoneId),
    edit: (newId) => ({ kind: 'split', nodeId, job, newId, position, zoneId }),
  };
}

/** A panel split has no pointer destination. Use an adjacent free spot in the source's zone. */
export function panelSplitAsk(session: Session, canvasId: string, nodeId: string, job: string): JobAsk | undefined {
  const model = getFrameModel(session, canvasId);
  if (!model || !canSplit(session, canvasId, nodeId, job)) return undefined;
  const refused = baseJobsRefusal(session, canvasId, [nodeId]);
  if (refused) return { refused };
  const { boxes } = displayedBoxes(session, canvasId, model);
  const source = boxes.get(nodeId);
  if (!source) return undefined;
  const { y } = source;
  let x = source.x + source.width + 32;
  for (const b of [...boxes.values()].sort((a, b) => a.x - b.x)) {
    if (b.y >= y + UNMEASURED_NODE.height || b.y + b.height <= y) continue;
    if (b.x < x + UNMEASURED_NODE.width && b.x + b.width > x) x = b.x + b.width + 32;
  }
  return splitAsk(session, canvasId, nodeId, job, { x, y }, model.memberOf.get(nodeId)?.[0] ?? null);
}

/** Drag and keyboard edits share the same preview, stale-request guard and undoable write. */
export async function confirmJobEdit(session: Session, canvasId: string, ask: JobAsk): Promise<boolean> {
  if ('refused' in ask) {
    noteWrite(session, ask.refused, false);
    return false;
  }
  const answer = await session.jobDialog.getState().ask(ask.request);
  if (answer.choice !== 'confirm') return false;
  const edit = ask.edit(answer.name);
  const result = session.graph.getState().editJobs(canvasId, edit);
  noteWrite(session, result, result.ok);
  if (result.ok && edit.kind === 'merge') session.canvas.getState().deselectNodes([edit.boxId]);
  return result.ok;
}
