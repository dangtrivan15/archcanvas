import { useMemo } from 'react';
import type { Canvas } from '../types';
import { composeCanvas, type Combined } from '../core/graph/combined';
import { isPatchCanvas, isReferenced } from '../storage/patchCanvases';
import { useFileStore } from './fileStore';
import { useBaseStore } from './baseStore';

interface Entry {
  version: number;
  base: Canvas | undefined;
  baseName: string;
  isPatch: boolean;
  referenced: boolean;
  combined: Combined | undefined;
}

/** Keyed by the own data object: a new object (any edit or reload) is a new key. */
const ownCache = new WeakMap<Canvas, Entry>();
/** The canvases this project has no file for. */
const baseOnlyCache = new Map<string, Entry>();

function fresh(
  e: Entry | undefined,
  version: number,
  base: Canvas | undefined,
  baseName: string,
  isPatch: boolean,
  referenced = false,
) {
  return e && e.version === version && e.base === base && e.baseName === baseName && e.isPatch === isPatch && e.referenced === referenced;
}

/**
 * The combined view of one canvas: the base's canvas with this project's file
 * applied. Undefined unless this project extends another and the base is ready,
 * so every caller falls back to the project's own data.
 *
 * The same inputs give the same object, which keeps ReactFlow's node arrays stable.
 */
export function getCombined(canvasId: string): Combined | undefined {
  const { project } = useFileStore.getState();
  const base = useBaseStore.getState();
  if (!project?.extends || base.status !== 'ready') return undefined;

  const baseName = base.baseName ?? project.extends;
  const baseCanvas = base.canvases.get(canvasId);
  const ownFile = project.canvases.get(canvasId);

  if (!ownFile) {
    const hit = baseOnlyCache.get(canvasId);
    if (fresh(hit, base.version, baseCanvas, baseName, false)) return hit!.combined;
    const combined = composeCanvas({ canvasId, baseName, base: baseCanvas });
    baseOnlyCache.set(canvasId, { version: base.version, base: baseCanvas, baseName, isPatch: false, referenced: false, combined });
    return combined;
  }

  const isPatch = isPatchCanvas(project, canvasId);
  const referenced = isReferenced(project, ownFile.filePath);
  const hit = ownCache.get(ownFile.data);
  if (fresh(hit, base.version, baseCanvas, baseName, isPatch, referenced)) return hit!.combined;
  const combined = composeCanvas({
    canvasId,
    baseName,
    base: baseCanvas,
    own: { data: ownFile.data, filePath: ownFile.filePath, isPatch, referenced },
  });
  ownCache.set(ownFile.data, { version: base.version, base: baseCanvas, baseName, isPatch, referenced, combined });
  return combined;
}

/** `getCombined` that re-renders when the canvas's file data or the base changes. */
export function useCombined(canvasId: string): Combined | undefined {
  const data = useFileStore((s) => s.project?.canvases.get(canvasId)?.data);
  const extending = useFileStore((s) => s.project?.extends);
  const version = useBaseStore((s) => s.version);
  const status = useBaseStore((s) => s.status);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => getCombined(canvasId), [canvasId, data, extending, version, status]);
}

/**
 * Every canvas of `own` (this project's file data by canvas id) combined with its
 * base, for views that compare whole projects. A canvas without a base canvas
 * stays as it is.
 */
export function toCombined(own: Map<string, Canvas>): Map<string, Canvas> {
  const { project } = useFileStore.getState();
  const base = useBaseStore.getState();
  if (!project?.extends || base.status !== 'ready') return new Map(own);

  const baseName = base.baseName ?? project.extends;
  const out = new Map<string, Canvas>();
  for (const id of new Set([...own.keys(), ...base.canvases.keys()])) {
    const data = own.get(id);
    const filePath = project.canvases.get(id)?.filePath ?? `.archcanvas/${id}.yaml`;
    const combined = composeCanvas({
      canvasId: id,
      baseName,
      base: base.canvases.get(id),
      own: data ? { data, filePath, isPatch: isPatchCanvas(project, id), referenced: isReferenced(project, filePath) } : undefined,
    });
    const canvas = combined?.canvas ?? data;
    if (canvas) out.set(id, canvas);
  }
  return out;
}

/**
 * What the canvas shows: the combined canvas of an extending project, else the
 * canvas's own data. Reads that decide what is on screen (navigation, summaries)
 * use this; anything that edits or saves reads `fileStore` instead.
 */
export function viewOf(canvasId: string): Canvas | undefined {
  return getCombined(canvasId)?.canvas ?? useFileStore.getState().getCanvas(canvasId)?.data;
}

/**
 * `own` with every canvas replaced by what it shows, so counts and summaries
 * over child canvases see the combined content. Canvases only the base has are added.
 */
export function viewsOf(own: Map<string, { data: Canvas }> | undefined): Map<string, { data: Canvas }> | undefined {
  const { project } = useFileStore.getState();
  const base = useBaseStore.getState();
  if (!project?.extends || base.status !== 'ready') return own;
  const out = new Map<string, { data: Canvas }>();
  for (const id of new Set([...(own?.keys() ?? []), ...base.canvases.keys()])) {
    const canvas = getCombined(id)?.canvas ?? own?.get(id)?.data;
    if (canvas) out.set(id, { data: canvas });
  }
  return out;
}
