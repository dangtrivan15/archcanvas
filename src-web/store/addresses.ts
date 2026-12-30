// CLI addresses for what the session shows: canvas names as the CLI names them, edge ends as core's index addresses
// them, and a diff walk step's address. Shared by the embed's events and the workbench, which may not import embed/.
import type { Session } from '@/session';
import type { DiffStep } from '@/core/diff/steps';
import { canvasNameOf, formatAddress } from '@/core/overlay/address';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { viewOf } from '@/store/combinedCanvas';
import { edgeKeyOf } from '@/types/edgeKey';
import type { Canvas } from '@/types';

/**
 * The name of each canvas the session shows, by canvas id. A child canvas's id is the id of the ref node that opens
 * it, and its file is that node's `ref`, as the resolver files them: so a canvas with no file of the project's own
 * (one only the base has) is named by the ref node that opens it.
 */
export function namesById(session: Session): Map<string, string> {
  const project = session.file.getState().project;
  const names = new Map<string, string>([[ROOT_CANVAS_KEY, canvasNameOf(MAIN_CANVAS_FILE)]]);
  if (!project) return names;
  for (const [id, own] of project.canvases) names.set(id, canvasNameOf(own.filePath));
  const base = project.extends ? session.base.getState().canvases : new Map<string, Canvas>();
  for (const canvas of [...[...project.canvases.values()].map((own) => own.data), ...base.values()]) {
    for (const node of canvas.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string' && !names.has(node.id)) names.set(node.id, canvasNameOf(node.ref));
    }
  }
  return names;
}

/**
 * An edge's end as core's index addresses it (`resolveEndpoint`, core/overlay/projectIndex.ts): `@ref/node` is the
 * child canvas's `name:node` when `ref` is a ref node on this canvas whose canvas is found by `childOf` and has the
 * node. Any other end, and a cross-scope one that doesn't resolve, stays `canvas:<end>`, as findings key it.
 * `childOf` defaults to the canvas the session shows.
 */
export function endAddress(
  session: Session,
  names: Map<string, string>,
  canvasId: string,
  shown: Canvas,
  end: string,
  childOf: (refId: string) => Canvas | undefined = (refId) => viewOf(session, refId),
): string {
  const slash = end.indexOf('/');
  if (end.startsWith('@') && slash !== -1) {
    const refId = end.slice(1, slash);
    const node = end.slice(slash + 1);
    const ref = shown.nodes?.find((n) => n.id === refId);
    const child = ref && 'ref' in ref && ref.ref ? childOf(refId) : undefined;
    if (child?.nodes?.some((n) => n.id === node)) return formatAddress({ canvas: names.get(refId) ?? refId, node });
  }
  return formatAddress({ canvas: names.get(canvasId) ?? canvasId, node: end });
}

/**
 * The CLI address of a walk step: `canvas:node` for a node, the ends' addresses and ports keyed as findings key an
 * edge for an edge. A removed edge exists only in the base, so its ends resolve against the base canvases.
 */
export function stepAddress(session: Session, step: DiffStep): string {
  const names = namesById(session);
  if (step.kind === 'node') return formatAddress({ canvas: names.get(step.canvasId) ?? step.canvasId, node: step.nodeId });
  const { baseCanvases, currentCanvases } = session.diff.getState();
  const removed = step.status === 'removed';
  const shown = removed ? baseCanvases.get(step.canvasId) : (viewOf(session, step.canvasId) ?? currentCanvases.get(step.canvasId));
  const { from, to } = step.edge;
  if (!shown) {
    const canvas = names.get(step.canvasId) ?? step.canvasId;
    return edgeKeyOf({ ...from, node: formatAddress({ canvas, node: from.node }) }, { ...to, node: formatAddress({ canvas, node: to.node }) });
  }
  const childOf = removed ? (id: string) => baseCanvases.get(id) : undefined;
  const at = (end: string) => endAddress(session, names, step.canvasId, shown, end, childOf);
  return edgeKeyOf({ ...from, node: at(from.node) }, { ...to, node: at(to.node) });
}
