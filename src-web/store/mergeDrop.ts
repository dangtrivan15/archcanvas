import type { Box, FrameModel, Point, Size } from '@/core/frames/types';
import { UNMEASURED_NODE } from '@/core/frames/geometry';
import { stackUnder } from '@/core/frames/stackDrop';
import { mergePreview, mergeRefusal, proposeJobName } from '@/core/graph/jobEdits';
import { NO_TYPES } from '@/core/graph/jobs';
import { canvasNameOf, formatAddress } from '@/core/overlay/address';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { nodeReferences } from '@/core/overlay/references';
import type { Node } from '@/types';
import type { Session } from '@/session';
import { viewOf } from './combinedCanvas';
import { shownProject } from './frameModel';
import { displayedBoxes } from './frameWrites';
import { baseJobsRefusal } from './graphStore';
import type { JobAsk, JobDialogRequest } from './jobDialogStore';

/** Where a drag of one box could end in a merge: the box's size as drawn, and the nodes that can take it. */
export interface StackDrop {
  boxId: string;
  size: Size;
  /** Each node that can take the box as a job, with its box as drawn, in drawing order. */
  stacks: { id: string; box: Box }[];
}

/**
 * Where a drag of `boxId` alone could merge it into another node, or undefined when it can't
 * merge anywhere: before the session's types are loaded, on a canvas that can't be written, for a
 * frame, or when no node on the canvas can take it as a job.
 */
export function stackDropOf(session: Session, canvasId: string, model: FrameModel, boxId: string): StackDrop | undefined {
  const registry = session.types.getState().registry;
  const canvas = viewOf(session, canvasId);
  if (!registry || !canvas || model.frames.has(boxId) || !session.canEdit(canvasId).ok) return undefined;
  const { boxes } = displayedBoxes(session, canvasId, model);
  const stacks = [...boxes]
    .filter(([id]) => id !== boxId && !mergeRefusal(canvas, boxId, id, registry))
    .map(([id, box]) => ({ id, box }));
  if (stacks.length === 0) return undefined;
  const { width, height } = boxes.get(boxId) ?? UNMEASURED_NODE;
  return { boxId, size: { width, height }, stacks };
}

/** The node the box lands on when dropped with its top-left corner at `at`. */
export function stackAt(drop: StackDrop, at: Point): string | undefined {
  return stackUnder({ ...at, ...drop.size }, drop.stacks);
}

/** The merge a finished drag asks for: only a drag of one box, dropped on a node that can take it. */
export function mergeTarget(
  session: Session,
  canvasId: string,
  model: FrameModel,
  dragged: ReadonlyMap<string, Point>,
): { boxId: string; stackId: string } | undefined {
  if (dragged.size !== 1) return undefined;
  const [[boxId, at]] = dragged;
  const drop = stackDropOf(session, canvasId, model, boxId);
  const stackId = drop && stackAt(drop, at);
  return stackId ? { boxId, stackId } : undefined;
}

/** What a job dialog calls node `id`: its display name, else its id. */
export const labelOf = (nodes: readonly Node[], id: string): string => {
  const n = nodes.find((node) => node.id === id);
  return (n && 'displayName' in n && n.displayName) || id;
};

/**
 * The job dialog request that confirms merging `boxId` into `stackId`: the job's name, and what
 * else the merge does: the unused default job it replaces, the box↔stack arrows it drops, and what
 * still points at the box from elsewhere in the project, which breaks.
 */
export function mergeRequest(session: Session, canvasId: string, boxId: string, stackId: string): JobDialogRequest {
  const canvas = viewOf(session, canvasId) ?? {};
  const registry = session.types.getState().registry ?? NO_TYPES;
  const preview = mergePreview(canvas, boxId, stackId, registry);
  const box = labelOf(canvas.nodes ?? [], boxId);
  const stack = labelOf(canvas.nodes ?? [], stackId);

  const notes: string[] = [];
  if (preview.replaces) notes.push(`Replaces the unused job '${preview.replaces}'.`);
  const n = preview.dropped;
  if (n > 0) notes.push(`${n} arrow${n === 1 ? '' : 's'} between '${box}' and '${stack}' will be removed.`);
  // The project the frames are drawn from: in an extending project, every canvas as it is shown.
  const project = shownProject(session);
  const loaded = project?.canvases.get(canvasId);
  if (project && loaded) {
    const address = formatAddress({ canvas: canvasNameOf(loaded.filePath), node: boxId });
    for (const line of nodeReferences(buildProjectIndex(project), address)) {
      notes.push(`Still points at '${address}': ${line}`);
    }
  }

  return {
    kind: 'merge',
    title: `Make '${box}' a job of '${stack}'?`,
    nameLabel: 'Job name',
    proposed: proposeJobName(boxId, preview.taken),
    taken: preview.taken,
    notes,
    confirmLabel: 'Merge',
  };
}

/**
 * What dropping box `boxId` on stack `stackId` does: asks to merge it, unless the base owns either node. Then no name
 * could make the merge, so nothing is asked and the refusal is shown instead.
 */
export function mergeAsk(session: Session, canvasId: string, { boxId, stackId }: { boxId: string; stackId: string }): JobAsk {
  const refused = baseJobsRefusal(session, canvasId, [boxId, stackId]);
  if (refused) return { refused };
  return {
    request: mergeRequest(session, canvasId, boxId, stackId),
    edit: (name) => ({ kind: 'merge', boxId, stackId, name }),
  };
}
