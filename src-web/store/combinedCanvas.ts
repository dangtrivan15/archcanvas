import { useMemo } from 'react';
import type { Canvas } from '../types';
import { composeCanvas, type Combined } from '../core/graph/combined';
import { MAIN_CANVAS_FILE, ROOT_CANVAS_KEY, type ResolvedProject } from '../storage/fileResolver';
import { isPatchCanvas, isReferenced } from '../storage/patchCanvases';
import { useFileStore } from './fileStore';
import { useBaseStore } from './baseStore';
import { projectPath } from '../core/projectFolder';
import type { Session } from '../session';
import type { BaseStoreState } from './baseStore';

/** What the combined view reads of the base: the hooks select these, the session form reads them whole. */
export type BaseInputs = Pick<BaseStoreState, 'status' | 'baseName' | 'canvases' | 'version'>;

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
/**
 * The canvases this project has no file for, keyed by the base's canvas map (a new
 * map on every base load) so two sessions never share an entry.
 */
const baseOnlyCache = new WeakMap<Map<string, Canvas>, Map<string, Entry>>();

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
export function getCombined(session: Session, canvasId: string): Combined | undefined {
  return combinedOf(session.file.getState().project, session.base.getState(), canvasId);
}

/** `getCombined` over plain inputs, so the hooks and the session form share it. */
export function combinedOf(project: ResolvedProject | null | undefined, base: BaseInputs, canvasId: string): Combined | undefined {
  if (!project?.extends || base.status !== 'ready') return undefined;

  const baseName = base.baseName ?? project.extends;
  const baseCanvas = base.canvases.get(canvasId);
  const ownFile = project.canvases.get(canvasId);

  if (!ownFile) {
    let byId = baseOnlyCache.get(base.canvases);
    if (!byId) baseOnlyCache.set(base.canvases, (byId = new Map()));
    const hit = byId.get(canvasId);
    if (fresh(hit, base.version, baseCanvas, baseName, false)) return hit!.combined;
    const combined = composeCanvas({ canvasId, baseName, base: baseCanvas });
    byId.set(canvasId, { version: base.version, base: baseCanvas, baseName, isPatch: false, referenced: false, combined });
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

/**
 * `getCombined` that re-renders when the project or the base changes. The whole project,
 * not only this canvas's data: whether the canvas is a patch, and whether a ref names
 * it, is said by the canvases above it. An unchanged canvas still gets the same object.
 */
export function useCombined(canvasId: string): Combined | undefined {
  const project = useFileStore((s) => s.project);
  const version = useBaseStore((s) => s.version);
  const status = useBaseStore((s) => s.status);
  const baseName = useBaseStore((s) => s.baseName);
  const canvases = useBaseStore((s) => s.canvases);
  return useMemo(
    () => combinedOf(project, { status, baseName, canvases, version }, canvasId),
    [canvasId, project, version, status, baseName, canvases],
  );
}

/**
 * The name a canvas shows, for a ref node's label. Returns a string, so a component using it
 * re-renders only when that name changes. When `enabled` is false nothing is computed and the
 * base is not subscribed to beyond constant values, so a node that is not a ref never re-renders for it.
 */
export function useShownDisplayName(canvasId: string, enabled: boolean): string | undefined {
  const status = useBaseStore((s) => (enabled ? s.status : undefined));
  const version = useBaseStore((s) => (enabled ? s.version : undefined));
  const baseName = useBaseStore((s) => (enabled ? s.baseName : undefined));
  const canvases = useBaseStore((s) => (enabled ? s.canvases : undefined));
  return useFileStore((s) => {
    if (!enabled) return undefined;
    const base = { status, version, baseName, canvases } as BaseInputs;
    const shown = combinedOf(s.project, base, canvasId)?.canvas ?? s.getCanvas(canvasId)?.data;
    return shown?.displayName;
  });
}

/**
 * Which of one revision's canvases are patches, and which files some canvas of it
 * names in a `ref`. Read from the revision's own canvases (root first), so a revision
 * other than the open one (HEAD, a disk version) is judged by what it says. A revision
 * without a root says nothing, and the open project answers instead.
 */
function revisionShape(
  own: Map<string, Canvas>,
  fileOf: (id: string) => string,
): { patchFiles: Set<string>; refFiles: Set<string> } | undefined {
  const root = own.get(ROOT_CANVAS_KEY);
  if (!root) return undefined;
  const byFile = new Map<string, Canvas>();
  for (const [id, data] of own) byFile.set(fileOf(id), data);
  const refFiles = new Set<string>();
  for (const data of own.values()) {
    for (const node of data.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string') refFiles.add(projectPath(node.ref));
    }
  }
  const patchFiles = new Set<string>();
  const visit = (file: string, data: Canvas | undefined) => {
    if (patchFiles.has(file)) return;
    patchFiles.add(file);
    for (const node of data?.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string' && (node as { add?: boolean }).add !== true) {
        const child = projectPath(node.ref);
        visit(child, byFile.get(child));
      }
    }
  };
  visit(fileOf(ROOT_CANVAS_KEY), root);
  return { patchFiles, refFiles };
}

/** The base a revision is combined with when it is not the session's own: the baseline's vendored copy. */
export interface BeforeBase {
  name: string;
  canvases: Map<string, Canvas>;
}

/**
 * Every canvas of `own` (one revision's file data by canvas id: the open project's,
 * HEAD's, or the disk's) combined with its base, for views that compare whole
 * projects. Whether a canvas is a patch, and whether a ref names it, is read from
 * `own` itself; the open project only supplies file names it has and `own` lacks.
 * A canvas without a base canvas stays as it is. With `before` given, `own` is combined with that
 * base instead of the session's, whether or not the open project extends.
 */
export function toCombined(session: Session, own: Map<string, Canvas>, before?: BeforeBase): Map<string, Canvas> {
  const project = session.file.getState().project;
  if (!project) return new Map(own);
  let baseName: string;
  let baseCanvases: Map<string, Canvas>;
  if (before) {
    baseName = before.name;
    baseCanvases = before.canvases;
  } else {
    const live = session.base.getState();
    if (!project.extends || live.status !== 'ready') return new Map(own);
    baseName = live.baseName ?? project.extends;
    baseCanvases = live.canvases;
  }
  const fileOf = (id: string) =>
    project.canvases.get(id)?.filePath ?? (id === ROOT_CANVAS_KEY ? MAIN_CANVAS_FILE : projectPath(`${id}.yaml`));
  const shape = revisionShape(own, fileOf);
  const out = new Map<string, Canvas>();
  for (const id of new Set([...own.keys(), ...baseCanvases.keys()])) {
    const data = own.get(id);
    const filePath = fileOf(id);
    const isPatch = shape ? shape.patchFiles.has(filePath) : isPatchCanvas(project, id);
    const referenced = shape ? shape.refFiles.has(filePath) : isReferenced(project, filePath);
    const combined = composeCanvas({
      canvasId: id,
      baseName,
      base: baseCanvases.get(id),
      own: data ? { data, filePath, isPatch, referenced } : undefined,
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
export function viewOf(session: Session, canvasId: string): Canvas | undefined {
  return getCombined(session, canvasId)?.canvas ?? session.file.getState().getCanvas(canvasId)?.data;
}

/**
 * `own` with every canvas replaced by what it shows, so counts and summaries
 * over child canvases see the combined content. Canvases only the base has are added.
 */
export function viewsOf(
  session: Session,
  own: Map<string, { data: Canvas }> | undefined,
): Map<string, { data: Canvas }> | undefined {
  const project = session.file.getState().project;
  const base = session.base.getState();
  if (!project?.extends || base.status !== 'ready') return own;
  const out = new Map<string, { data: Canvas }>();
  for (const id of new Set([...(own?.keys() ?? []), ...base.canvases.keys()])) {
    const canvas = getCombined(session, id)?.canvas ?? own?.get(id)?.data;
    if (canvas) out.set(id, { data: canvas });
  }
  return out;
}
