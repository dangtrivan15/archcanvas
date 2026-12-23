import { useMemo } from 'react';
import { buildFrameModel } from '@/core/frames/model';
import type { FrameModel } from '@/core/frames/types';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY, type LoadedCanvas, type ResolvedProject } from '@/storage/fileResolver';
import type { Session } from '../session';
import { useBaseStore } from './baseStore';
import { combinedOf, type BaseInputs } from './combinedCanvas';
import { useFileStore } from './fileStore';
import { projectPath } from '@/core/projectFolder';

/** The overlay functions only understand plain lists; a canvas still holding `{ append }` is not one. */
const hasPlainLists = (nodes: readonly { contains?: unknown; acceptsFrom?: unknown }[]) =>
  nodes.every((n) => (n.contains == null || Array.isArray(n.contains)) && (n.acceptsFrom == null || Array.isArray(n.acceptsFrom)));

/**
 * The project as the canvas shows it: an own project as it is, an extending one with
 * every canvas replaced by its combined view (file names stay the base's). Undefined
 * while an extending project's base is not ready, so no frames are drawn from half a view.
 */
export function shownProject(session: Session): ResolvedProject | undefined {
  return shownOf(session.file.getState().project, session.base.getState());
}

function shownOf(project: ResolvedProject | null | undefined, base: BaseInputs): ResolvedProject | undefined {
  if (!project) return undefined;
  if (!project.extends) return project;
  if (base.status !== 'ready') return undefined;

  const rootView = combinedOf(project, base, ROOT_CANVAS_KEY);
  if (!rootView) return undefined;
  const root: LoadedCanvas = { filePath: MAIN_CANVAS_FILE, data: rootView.canvas };
  const canvases = new Map<string, LoadedCanvas>([[ROOT_CANVAS_KEY, root]]);
  const byFile = new Map<string, LoadedCanvas>([[MAIN_CANVAS_FILE, root]]);

  // Depth-first from the root, as the resolver keys canvases: the first ref node reaching a file names its canvas.
  const visit = (canvas: LoadedCanvas) => {
    for (const node of canvas.data.nodes ?? []) {
      // A combined ref node keeps the base's `ref`: a patch's `ref` is never merged.
      if (!('ref' in node) || !node.ref) continue;
      const filePath = projectPath(node.ref);
      if (byFile.has(filePath)) continue;
      const view = combinedOf(project, base, node.id)?.canvas;
      if (!view || !hasPlainLists(view.nodes ?? [])) continue;
      const child: LoadedCanvas = { filePath, data: view };
      byFile.set(filePath, child);
      canvases.set(node.id, child);
      visit(child);
    }
  };
  if (!hasPlainLists(root.data.nodes ?? [])) return undefined;
  visit(root);
  return { root, canvases, byFile, errors: [] };
}

interface Slot {
  version: number;
  status: string;
  project: ResolvedProject | undefined;
  models: Map<string, FrameModel>;
}
/** Keyed by the project's canvas map (a new map on every edit or reload), so two sessions never share a slot. */
const slots = new WeakMap<object, Slot>();

/** Memoised on what the view is made of, so frames recompute on an edit but not on a render. */
export function getFrameModel(session: Session, canvasId: string): FrameModel | undefined {
  return frameModelOf(session.file.getState().project, session.base.getState(), canvasId);
}

function frameModelOf(
  fileProject: ResolvedProject | null | undefined,
  base: BaseInputs,
  canvasId: string,
): FrameModel | undefined {
  const canvases = fileProject?.canvases;
  if (!fileProject || !canvases) return undefined;
  let slot = slots.get(canvases);
  if (!slot || slot.version !== base.version || slot.status !== base.status) {
    slot = { version: base.version, status: base.status, project: shownOf(fileProject, base), models: new Map() };
    slots.set(canvases, slot);
  }
  if (!slot.project?.canvases.has(canvasId)) return undefined;
  let model = slot.models.get(canvasId);
  if (!model) {
    model = buildFrameModel(slot.project, canvasId);
    slot.models.set(canvasId, model);
  }
  return model;
}

export function useFrameModel(canvasId: string): FrameModel | undefined {
  const project = useFileStore((s) => s.project);
  const version = useBaseStore((s) => s.version);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName);
  const baseCanvases = useBaseStore((s) => s.canvases);
  return useMemo(
    () => frameModelOf(project, { status, baseName, canvases: baseCanvases, version }, canvasId),
    [canvasId, project, version, status, baseName, baseCanvases]
  );
}
