import type { Point } from '@/core/frames/types';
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
 * id on the canvas, and the zones the box joins, which are those that list `nodeId`, as the split writes them.
 */
export function splitRequest(session: Session, canvasId: string, nodeId: string, job: string): JobDialogRequest {
  const nodes = viewOf(session, canvasId)?.nodes ?? [];
  const ids = nodes.map((n) => n.id);
  const zones = nodes.filter((n) => listEntries((n as { contains?: Appendable<string> }).contains).includes(nodeId));
  return {
    kind: 'split',
    title: `Make job '${job}' its own node?`,
    nameLabel: 'Node id',
    proposed: proposeNodeId(job, ids),
    taken: ids,
    notes: zones.map((zone) => `Joins zone '${labelOf(nodes, zone.id)}'.`),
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
  const registry = session.types.getState().registry;
  const canvas = viewOf(session, canvasId);
  if (!registry || !canvas || !session.canEdit(canvasId).ok) return undefined;
  const from = (canvas.nodes ?? []).find((n) => n.id === nodeId);
  if (!from || !jobsOf(from).some((j) => j.name === job)) return undefined;

  if (target.kind === 'node') {
    const toId = target.id;
    if (toId === nodeId || movePreview(canvas, nodeId, job, toId, registry).refusal) return undefined;
    const refused = baseJobsRefusal(session, canvasId, [nodeId, toId]);
    if (refused) return { refused };
    return {
      request: moveRequest(session, canvasId, nodeId, job, toId),
      edit: (name) => ({ kind: 'move', fromId: nodeId, job, toId, name }),
    };
  }

  const refused = baseJobsRefusal(session, canvasId, [nodeId]);
  if (refused) return { refused };
  return {
    request: splitRequest(session, canvasId, nodeId, job),
    edit: (newId) => ({ kind: 'split', nodeId, job, newId, position: { x: at.x, y: at.y } }),
  };
}
