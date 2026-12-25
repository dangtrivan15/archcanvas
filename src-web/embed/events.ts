// What a host is told of the box's state, read from a session as plain data. Canvases are named as the CLI names
// them, by their file, so an address from an event is one `reveal` and `archcanvas validate` both understand.
import type { Session } from '@/session';
import { canvasNameOf, formatAddress } from '@/core/overlay/address';
import { edgeRefKey } from '@/core/graph/engine';
import { projectPath } from '@/core/projectFolder';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { viewOf } from '@/store/combinedCanvas';
import { edgeKeyOf } from '@/types/edgeKey';
import type { ArchCanvasEvent } from './contract';

export type NavigateEvent = Extract<ArchCanvasEvent, { type: 'navigate' }>;
export type SelectionEvent = Extract<ArchCanvasEvent, { type: 'selection' }>;

/** The canvas's name: its file's, the root's being `main`. A canvas only the base has takes the file the combined view gives it. */
export function canvasNameOfId(session: Session, canvasId: string): string {
  const file =
    session.file.getState().project?.canvases.get(canvasId)?.filePath ??
    (canvasId === ROOT_CANVAS_KEY ? MAIN_CANVAS_FILE : projectPath(`${canvasId}.yaml`));
  return canvasNameOf(file);
}

/** The id of the canvas a name names, among the project's canvases and, for an extending project, the base's. */
export function canvasIdOfName(session: Session, name: string): string | undefined {
  const project = session.file.getState().project;
  if (!project) return undefined;
  const baseIds = project.extends ? session.base.getState().canvases.keys() : [];
  for (const id of new Set([...project.canvases.keys(), ...baseIds])) {
    if (canvasNameOfId(session, id) === name) return id;
  }
  return undefined;
}

/** The canvas shown, and the breadcrumb down to it, by name. */
export function navigateEvent(session: Session): NavigateEvent {
  const { currentCanvasId, breadcrumb } = session.navigation.getState();
  return {
    type: 'navigate',
    canvas: canvasNameOfId(session, currentCanvasId),
    path: breadcrumb.map((entry) => canvasNameOfId(session, entry.canvasId)),
  };
}

/**
 * The selection as addresses on the canvas shown: each node as `canvas:node`, each edge keyed by its ends' addresses
 * and ports as findings key it. A selected edge the canvas no longer shows is left out.
 */
export function selectionEvent(session: Session): SelectionEvent {
  const canvasId = session.navigation.getState().currentCanvasId;
  const canvas = canvasNameOfId(session, canvasId);
  const at = (node: string) => formatAddress({ canvas, node });
  const shown = new Map((viewOf(session, canvasId)?.edges ?? []).map((e) => [edgeRefKey(e), e]));
  const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
  const edges = [...selectedEdgeKeys].flatMap((key) => {
    const e = shown.get(key);
    return e ? [edgeKeyOf(at(e.from.node), e.from.port, at(e.to.node), e.to.port)] : [];
  });
  return { type: 'selection', nodes: [...selectedNodeIds].map(at), edges };
}
