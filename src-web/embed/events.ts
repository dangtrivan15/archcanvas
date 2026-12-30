// What a host is told of the box's state, read from a session as plain data. Canvases are named as the CLI names
// them, by their file, so an address from an event is one `reveal` and `archcanvas validate` both understand.
import type { Session } from '@/session';
import { formatAddress } from '@/core/overlay/address';
import { edgeRefKey } from '@/core/graph/engine';
import { endAddress, namesById } from '@/store/addresses';
import { viewOf } from '@/store/combinedCanvas';
import { edgeKeyOf } from '@/types/edgeKey';
import type { ArchCanvasEvent } from './contract';

export type NavigateEvent = Extract<ArchCanvasEvent, { type: 'navigate' }>;
export type SelectionEvent = Extract<ArchCanvasEvent, { type: 'selection' }>;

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
