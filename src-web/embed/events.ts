// What a host is told of the box's state, read from a session as plain data. Canvases are named as the CLI names
// them, by their file, so an address from an event is one `reveal` and `archcanvas validate` both understand.
import type { Session } from '@/session';
import { canvasNameOf, formatAddress } from '@/core/overlay/address';
import { edgeRefKey } from '@/core/graph/engine';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { viewOf } from '@/store/combinedCanvas';
import { edgeKeyOf } from '@/types/edgeKey';
import type { Canvas } from '@/types';
import type { ArchCanvasEvent } from './contract';

export type NavigateEvent = Extract<ArchCanvasEvent, { type: 'navigate' }>;
export type SelectionEvent = Extract<ArchCanvasEvent, { type: 'selection' }>;

/**
 * The name of each canvas the session shows, by canvas id. A child canvas's id is the id of the ref node that opens
 * it, and its file is that node's `ref`, as the resolver files them: so a canvas with no file of the project's own
 * (one only the base has) is named by the ref node that opens it.
 */
function namesById(session: Session): Map<string, string> {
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

/** The canvas's name, as the CLI's addresses name it: its file's, the root's being `main`; its id when no ref node opens it. */
export function canvasNameOfId(session: Session, canvasId: string): string {
  return namesById(session).get(canvasId) ?? canvasId;
}

/** The id of the canvas a name names, among the canvases the session shows. */
export function canvasIdOfName(session: Session, name: string): string | undefined {
  if (!session.file.getState().project) return undefined;
  for (const [id, named] of namesById(session)) if (named === name) return id;
  return undefined;
}

/** The canvas shown, and the breadcrumb down to it, by name. */
export function navigateEvent(session: Session): NavigateEvent {
  const { currentCanvasId, breadcrumb } = session.navigation.getState();
  const names = namesById(session);
  const nameOf = (id: string) => names.get(id) ?? id;
  return { type: 'navigate', canvas: nameOf(currentCanvasId), path: breadcrumb.map((entry) => nameOf(entry.canvasId)) };
}

/**
 * An edge's end as core's index addresses it (`resolveEndpoint`, core/overlay/projectIndex.ts): `@ref/node` is the
 * child canvas's `name:node` when `ref` is a ref node on this canvas whose canvas is shown and has the node. Any
 * other end, and a cross-scope one that doesn't resolve, stays `canvas:<end>`, as findings key it.
 */
function endAddress(session: Session, names: Map<string, string>, canvasId: string, shown: Canvas, end: string): string {
  const slash = end.indexOf('/');
  if (end.startsWith('@') && slash !== -1) {
    const refId = end.slice(1, slash);
    const node = end.slice(slash + 1);
    const ref = shown.nodes?.find((n) => n.id === refId);
    const child = ref && 'ref' in ref && ref.ref ? viewOf(session, refId) : undefined;
    if (child?.nodes?.some((n) => n.id === node)) return formatAddress({ canvas: names.get(refId) ?? refId, node });
  }
  return formatAddress({ canvas: names.get(canvasId) ?? canvasId, node: end });
}

/**
 * The selection as addresses on the canvas shown: each node as `canvas:node`, each edge keyed by its ends' addresses
 * and ports as findings key it. A selected edge the canvas no longer shows is left out.
 */
export function selectionEvent(session: Session): SelectionEvent {
  const canvasId = session.navigation.getState().currentCanvasId;
  const names = namesById(session);
  const canvas = names.get(canvasId) ?? canvasId;
  const shown = viewOf(session, canvasId);
  const byKey = new Map((shown?.edges ?? []).map((e) => [edgeRefKey(e), e]));
  const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
  const edges = [...selectedEdgeKeys].flatMap((key) => {
    const e = byKey.get(key);
    if (!e || !shown) return [];
    const at = (end: string) => endAddress(session, names, canvasId, shown, end);
    return [edgeKeyOf({ ...e.from, node: at(e.from.node) }, { ...e.to, node: at(e.to.node) })];
  });
  return { type: 'selection', nodes: [...selectedNodeIds].map((node) => formatAddress({ canvas, node })), edges };
}
