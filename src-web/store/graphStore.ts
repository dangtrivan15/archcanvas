import { createStore, type StoreApi } from 'zustand';
import { produceWithPatches } from 'immer';
import type { Node, Edge, Entity, Position } from '@/types';
import { isFlatYamlName } from '@/core/refName';
import type { EngineResult } from '@/core/graph/types';
import { applyJobEdit, type JobEdit } from '@/core/graph/jobEdits';
import type { InlineNodeUpdates, EdgeRef, EdgeUpdates, EntityUpdates } from '@/core/graph/engine';
import {
  addNode as engineAddNode,
  removeNode as engineRemoveNode,
  updateNode as engineUpdateNode,
  updateNodePosition as engineUpdateNodePosition,
  addEdge as engineAddEdge,
  removeEdge as engineRemoveEdge,
  updateEdge as engineUpdateEdge,
  addEntity as engineAddEntity,
  removeEntity as engineRemoveEntity,
  updateEntity as engineUpdateEntity,
} from '@/core/graph/engine';
import {
  patchAddEdge,
  patchJobEdit,
  patchCheckNewEntity,
  patchCheckNewId,
  patchRemoveEdge,
  patchRemoveEntity,
  patchRemoveNode,
  patchUpdateEdge,
  patchUpdateEntity,
  patchUpdateNode,
  type PatchCtx,
} from '@/core/graph/patchEdit';
import { isPatchCanvas, isBaseOwnedEntry, isReferenced } from '@/storage/patchCanvases';
import { APP_MANAGED_PATHS } from '@/core/overlay/unreferenced';
import type { Session } from '@/session';
import { sessionStore } from '@/session/storeHook';
import { getCombined } from './combinedCanvas';
import { isBaseNode } from '@/core/graph/combined';
import type { Canvas } from '@/types';
import type { MembershipChange, Point } from '@/core/frames/types';
import { projectPath } from '@/core/projectFolder';

export interface GraphStoreState {
  addNode(canvasId: string, node: Node): EngineResult;
  removeNode(canvasId: string, nodeId: string): EngineResult;
  updateNode(canvasId: string, nodeId: string, updates: InlineNodeUpdates): EngineResult;
  updateNodePosition(canvasId: string, nodeId: string, position: Position): EngineResult;
  /**
   * Changes which zones list which nodes and where those nodes sit, as one undo step
   * (it joins a batch the caller has open). Nothing is written when any part is refused.
   */
  setMembership(canvasId: string, changes: readonly MembershipChange[], positions: ReadonlyMap<string, Point>): EngineResult;
  addEdge(canvasId: string, edge: Edge): EngineResult;
  /** Merges, moves, splits or renames jobs, as one undo step. */
  editJobs(canvasId: string, edit: JobEdit): EngineResult;
  removeEdge(canvasId: string, ref: EdgeRef): EngineResult;
  updateEdge(canvasId: string, ref: EdgeRef, updates: EdgeUpdates): EngineResult;
  addEntity(canvasId: string, entity: Entity): EngineResult;
  removeEntity(canvasId: string, entityName: string): EngineResult;
  updateEntity(canvasId: string, entityName: string, updates: EntityUpdates): EngineResult;
  createSubsystem(
    parentCanvasId: string,
    input: { id: string; type: string; displayName?: string; fileName?: string },
  ): EngineResult;
}

type ResolveResult =
  | { data: Canvas; error?: undefined }
  | { data?: undefined; error: EngineResult };

function resolveCanvas(session: Session, canvasId: string): ResolveResult {
  const canvas = session.file.getState().getCanvas(canvasId);
  if (!canvas) {
    return { error: { ok: false, error: { code: 'CANVAS_NOT_FOUND', canvasId } } };
  }
  const gate = session.canEdit(canvasId);
  if (!gate.ok) {
    const error: EngineResult = gate.reason === 'project-view-only'
      ? { ok: false, error: { code: 'PROJECT_VIEW_ONLY' } }
      : { ok: false, error: { code: 'CANVAS_READ_ONLY', canvasId } };
    return { error };
  }
  return { data: canvas.data };
}

// null → undefined: engine accepts NodeDefRegistry | undefined
/** What a job edit resolves types with while none are loaded: nothing. */
const NO_TYPES = { resolve: () => undefined };

function getRegistry(session: Session) {
  return session.types.getState().registry ?? undefined;
}

/**
 * An entry the user creates, as `canvasId` must hold it. In an extending project's
 * patch file it is an addition: the app shows none of the base, so it says `add: true`
 * (a clash with a base id is then `patch-target-exists`). Anywhere else `add` means
 * nothing, so a copied one is dropped.
 */
function created<T extends { add?: boolean }>(session: Session, canvasId: string, entry: T): T {
  const project = session.file.getState().project;
  if (project && isPatchCanvas(project, canvasId)) return { ...entry, add: true };
  if (!('add' in entry)) return entry;
  const { add: _add, ...rest } = entry;
  return rest as T;
}

/**
 * What an edit to `canvasId` needs to be written as patch entries: present when
 * the canvas is this project's own patch and the base is ready, so the user
 * edits the combined canvas. Otherwise edits go to the file's data as they are.
 */
function patchCtx(session: Session, canvasId: string, patch: Canvas): PatchCtx | undefined {
  const project = session.file.getState().project;
  if (!project || !isPatchCanvas(project, canvasId)) return undefined;
  const combined = getCombined(session, canvasId);
  const base = session.base.getState().canvases.get(canvasId);
  if (!combined || !base) return undefined;
  return { patch, base, combined, registry: getRegistry(session) };
}

/** Whether `canvasId` is an extending project's own patch file (edited as it is when the base is not ready). */
function isPatchFile(session: Session, canvasId: string): boolean {
  const project = session.file.getState().project;
  return !!project && isPatchCanvas(project, canvasId);
}

/** The base canvas holding the ref node `id`, and that node's ref (the base's file name). */
function baseParentOf(session: Session, id: string): { parent: string; ref: string } | undefined {
  for (const [parent, canvas] of session.base.getState().canvases) {
    for (const n of canvas.nodes ?? []) {
      if (n.id === id && 'ref' in n && typeof n.ref === 'string') return { parent, ref: n.ref };
    }
  }
  return undefined;
}

/**
 * The file name (under `archcanvas`) for this project's patch of base subsystem `id`.
 * A base's `ref` is never used as a path: only its last segment is kept, and only if it
 * is a plain `.yaml` name; otherwise the name comes from the canvas id. A name already
 * taken (by a canvas of the project, or by a file the project does not load) gets `-2`, `-3`, ….
 */
export function patchFileName(ref: string, id: string, taken: (name: string) => boolean): string {
  const last = ref.split(/[\\/]/).pop() ?? '';
  const plain = isFlatYamlName(last);
  const stem0 = (plain ? last.slice(0, -'.yaml'.length) : id.replace(/[^A-Za-z0-9._-]/g, '_')).replace(/^\.+/, '_');
  const stem = stem0 === '' ? 'canvas' : stem0;
  let name = `${stem}.yaml`;
  for (let n = 2; taken(name); n++) name = `${stem}-${n}.yaml`;
  return name;
}

/**
 * Whether a file name under `archcanvas` is taken: by a canvas of the project, by a
 * file some `ref` of the project names (loaded or not), by (with `withBase`) a canvas file of the base chain,
 * by a file the app manages, by a file on disk when the project opened or at a later watcher poll (loaded or
 * not), or by a file this session registered or saved. Case-insensitive.
 */
function nameTaken(session: Session, withBase = false): (name: string) => boolean {
  const project = session.file.getState().project;
  const taken = new Set(
    [...(withBase ? session.base.getState().baseFiles : []), ...APP_MANAGED_PATHS.filter((p) => !p.endsWith('/'))].map((n) =>
      n.toLowerCase(),
    ),
  );
  for (const [file, canvas] of project?.byFile ?? []) {
    taken.add(file.slice(file.lastIndexOf('/') + 1).toLowerCase());
    for (const node of canvas.data.nodes ?? []) {
      if ('ref' in node && typeof node.ref === 'string') taken.add(node.ref.slice(node.ref.lastIndexOf('/') + 1).toLowerCase());
    }
  }
  return (name) => taken.has(name.toLowerCase()) || session.files.has(name);
}

/** Refuses a caller-chosen subsystem file name that is not a flat `.yaml` name or is already taken. */
function refuseFileName(session: Session, fileName: string | undefined): EngineResult | null {
  if (fileName === undefined) return null;
  if (!isFlatYamlName(fileName)) return { ok: false, error: { code: 'INVALID_FILE_NAME', fileName } };
  if (nameTaken(session, true)(fileName)) return { ok: false, error: { code: 'FILE_NAME_TAKEN', fileName } };
  return null;
}

/** What an op says about an edit on a canvas: the error that refuses it, or null. */
type Check = (ctx: PatchCtx) => EngineResult | null;
const failure = (r: EngineResult): EngineResult | null => (r.ok ? null : r);

/**
 * Makes sure this project has a patch file for every base subsystem on the way
 * to `canvasId`, so an edit there has a file to land in. Each unreferenced
 * ancestor is handled top down: its canvas is registered (clean) under the base's
 * file name with an empty patch, then the parent patch's entry for the ref node
 * gets `ref` (a `{ id, ref }` entry is created if there is none), as a history
 * entry on the parent. The canvas becomes dirty only through the edit itself.
 * Callers run this before any batch starts, so no batch spans two canvases.
 *
 * `check` runs the edit against an empty patch first: if the edit would be
 * refused, nothing is created. Does nothing unless the base is ready and
 * `canvasId` is a base canvas this project has no patch for.
 */
export function ensureOwnPatch(session: Session, canvasId: string, check?: Check): EngineResult | null {
  const file = session.file.getState();
  const base = session.base.getState().canvases.get(canvasId);
  const combined = getCombined(session, canvasId);
  if (!file.project?.extends || !base || !combined || isPatchCanvas(file.project, canvasId)) return null;

  // Work out the chain first: nothing is written until the whole edit is known to go through.
  const chain: { id: string; ref: string; parent: string }[] = [];
  let cur = canvasId;
  while (!isPatchCanvas(session.file.getState().project!, cur)) {
    const project = session.file.getState().project!;
    const own = project.canvases.get(cur);
    // A canvas a ref names is a subsystem this project adds: not the base's, so not ours to patch.
    if (own && isReferenced(project, own.filePath)) return null;
    const up = baseParentOf(session, cur);
    if (!up) return null;
    const parentEntries = (project.canvases.get(up.parent)?.data.nodes ?? []).filter((n) => n.id === cur);
    // This project removes the subsystem: there is nothing to edit, and a ref on a removal entry is dead.
    if (parentEntries.some((n) => (n as { remove?: boolean }).remove === true)) {
      return { ok: false, error: { code: 'CANVAS_NOT_FOUND', canvasId } };
    }
    const parentEntry = parentEntries[0];
    if (parentEntry && 'ref' in parentEntry && typeof parentEntry.ref === 'string') {
      return { ok: false, error: { code: 'PATCH_REF_UNLOADED', nodeId: cur, ref: parentEntry.ref } };
    }
    chain.unshift({ id: cur, ref: up.ref, parent: up.parent });
    cur = up.parent;
  }

  const refused = check?.({ patch: {} as unknown as Canvas, base, combined, registry: getRegistry(session) });
  if (refused) return refused;

  for (const { id, ref, parent } of chain) {
    const target = resolveCanvas(session, parent);
    if (target.error) return target.error;
    const project = session.file.getState().project!;
    const registered = project.canvases.get(id);
    let name: string;
    if (registered) {
      name = registered.filePath.slice(registered.filePath.lastIndexOf('/') + 1);
    } else {
      name = patchFileName(ref, id, nameTaken(session));
      const reg = session.file.getState().registerCanvas(id, projectPath(name), {} as unknown as Canvas);
      if (!reg.ok) return { ok: false, error: reg.error };
      session.file.getState().markClean(id);
    }
    const [data, patches, inversePatches] = produceWithPatches(target.data, (draft) => {
      const nodes = (draft.nodes ??= []) as unknown as Record<string, unknown>[];
      const entry = nodes.find((n) => n.id === id && n.add !== true);
      if (entry) entry.ref = name;
      else nodes.push({ id, ref: name });
    });
    applyResult(session, parent, { ok: true, data, patches, inversePatches, warnings: [] });
  }
  return null;
}

/** `canvasId`'s data and, on a combined canvas, its patch context; or the error that refuses the edit. */
function resolveEdit(
  session: Session,
  canvasId: string,
  check?: Check,
): { data: Canvas; ctx?: PatchCtx; error?: undefined } | { error: EngineResult } {
  const refused = ensureOwnPatch(session, canvasId, check);
  if (refused) return { error: refused };
  const resolved = resolveCanvas(session, canvasId);
  if (resolved.error) return { error: resolved.error };
  return { data: resolved.data, ctx: patchCtx(session, canvasId, resolved.data) };
}

/** Whether the base owns node `nodeId` of `canvasId`: its position, and which zone lists it, are not this project's to write. */
function isBaseOwned(session: Session, canvasId: string, nodeId: string): boolean {
  const combined = getCombined(session, canvasId);
  const project = session.file.getState().project;
  const entry = session.file.getState().getCanvas(canvasId)?.data.nodes?.find((n) => n.id === nodeId);
  return combined ? isBaseNode(combined, nodeId) : !!project && !!entry && isBaseOwnedEntry(project, canvasId, entry);
}

/**
 * The refusal any job edit naming `nodeIds` on `canvasId` meets when the base owns one of them: a base node's jobs
 * are the base's, whatever name the edit gives. Undefined when this project owns them all. A job gesture checks it
 * before asking for a name, so it never asks for an edit that can't be made.
 */
export function baseJobsRefusal(session: Session, canvasId: string, nodeIds: readonly string[]): EngineResult | undefined {
  const nodeId = nodeIds.find((id) => isBaseOwned(session, canvasId, id));
  return nodeId === undefined ? undefined : { ok: false, error: { code: 'BASE_NODE_JOBS', nodeId } };
}

/**
 * Each zone `changes` touches with the list it ends up with, in first-touched order.
 * Lists start from `view`'s; in change order a node leaves `from` and joins `to` unless
 * already listed. A zone that loses its last member keeps `contains: []`, so it stays a zone.
 */
function membershipLists(view: Canvas, changes: readonly MembershipChange[]): [zoneId: string, contains: string[]][] {
  const lists = new Map<string, string[]>();
  const listOf = (zoneId: string) => {
    if (!lists.has(zoneId)) {
      const zone = (view.nodes ?? []).find((n) => n.id === zoneId) as { contains?: unknown } | undefined;
      lists.set(zoneId, Array.isArray(zone?.contains) ? [...zone.contains] : []);
    }
    return lists.get(zoneId)!;
  };
  for (const { nodeId, from, to } of changes) {
    if (from !== undefined) {
      const list = listOf(from);
      const at = list.indexOf(nodeId);
      if (at !== -1) list.splice(at, 1);
    }
    if (to !== undefined) {
      const list = listOf(to);
      if (!list.includes(nodeId)) list.push(nodeId);
    }
  }
  return [...lists];
}

/** The first reason `changes` and `positions` can't be written to `canvasId`, or null. `hasCtx`: edits land in a patch file over `view`. */
function refuseMembership(
  session: Session,
  canvasId: string,
  view: Canvas,
  changes: readonly MembershipChange[],
  positions: ReadonlyMap<string, Point>,
  dryRun: (zoneId: string, contains: string[]) => EngineResult,
  hasCtx: boolean,
): EngineResult | null {
  const shown = new Set((view.nodes ?? []).map((n) => n.id));
  const missing = (id: string): EngineResult => ({ ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: id } });
  const named = changes.flatMap(({ nodeId, from, to }) => [nodeId, from, to].filter((id): id is string => id !== undefined));
  for (const id of [...named, ...positions.keys()]) if (!shown.has(id)) return missing(id);

  for (const id of [...changes.map((ch) => ch.nodeId), ...positions.keys()]) {
    if (isBaseOwned(session, canvasId, id)) return { ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: id } };
  }

  const lists = membershipLists(view, changes);
  if (!hasCtx) {
    for (const [zoneId] of lists) {
      if (isBaseOwned(session, canvasId, zoneId)) return { ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId: zoneId } };
    }
  }
  for (const [zoneId, contains] of lists) {
    const result = dryRun(zoneId, contains);
    if (!result.ok) return result;
  }
  return null;
}

function applyResult(session: Session, canvasId: string, result: EngineResult): EngineResult {
  if (result.ok) {
    session.file.getState().updateCanvasData(canvasId, result.data);
    session.history.getState().pushPatches(canvasId, result.patches, result.inversePatches);
  }
  return result;
}

/**
 * Run a position-writing op. Nodes that lack a `position` but are drawn at an
 * auto-placed spot get that spot written first, so the first position write
 * saves the whole picture. Pins and `op` are one undo entry. A canvas
 * `resolveCanvas` refuses gets nothing written, pins included.
 */
function withPins(
  session: Session,
  canvasId: string,
  op: () => EngineResult,
  skipNodeId?: string,
): EngineResult {
  const resolved = resolveCanvas(session, canvasId);
  if (resolved.error) return resolved.error;

  const pins = session.placement.getState().pinnable(canvasId, resolved.data);
  // In a patch file the base owns the position of an entry that enriches a base node.
  const project = session.file.getState().project;
  if (project) {
    const combined = getCombined(session, canvasId);
    for (const n of resolved.data.nodes ?? []) {
      if (pins.has(n.id) && isBaseOwnedEntry(project, canvasId, n, combined)) pins.delete(n.id);
    }
  }
  if (skipNodeId !== undefined) pins.delete(skipNodeId);
  // A pushed spot pictures the positions before this write. Kept, a later write in the same
  // batch would put a node this one moves (the moved node included) back on its stale spot.
  // The renderer publishes fresh pushes once the batch lands.
  session.placement.getState().setPushed(canvasId, new Map());
  if (pins.size === 0) return op();

  const hs = session.history.getState();
  hs.beginBatch();
  try {
    for (const [nodeId, position] of pins) {
      // Each write replaces the canvas data, so read it again.
      const current = session.file.getState().getCanvas(canvasId)?.data;
      if (!current) break;
      applyResult(session, canvasId, engineUpdateNodePosition(current, nodeId, position));
    }
    return op();
  } finally {
    hs.commitBatch();
  }
}

/**
 * Moves node `nodeId` to `position`. The base owns the layout of its own nodes: nothing is
 * written, pins included. Before the base is ready, a patch entry without `add: true` is one of them.
 */
function moveNode(session: Session, canvasId: string, nodeId: string, position: Position): EngineResult {
  if (isBaseOwned(session, canvasId, nodeId)) {
    return { ok: false, error: { code: 'BASE_NODE_POSITION', nodeId } };
  }
  return withPins(session, canvasId, () => {
    const resolved = resolveCanvas(session, canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(session, canvasId, engineUpdateNodePosition(resolved.data, nodeId, position));
  }, nodeId);
}

export function createGraphStore(session: Session): StoreApi<GraphStoreState> {
  return createStore<GraphStoreState>()(() => ({
    addNode(canvasId, node) {
      // An id the combined canvas already shows is refused before any pin is written.
      const target = resolveEdit(session, canvasId, (ctx) => patchCheckNewId(ctx, node.id));
      if (target.error) return target.error;
      const clash = target.ctx && patchCheckNewId(target.ctx, node.id);
      if (clash) return clash;

      const add = () => {
        const resolved = resolveCanvas(session, canvasId);
        if (resolved.error) return resolved.error;
        return applyResult(session, canvasId, engineAddNode(resolved.data, created(session, canvasId, node), getRegistry(session)));
      };
      return node.position ? withPins(session, canvasId, add) : add();
    },

    removeNode(canvasId, nodeId) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchRemoveNode(ctx, nodeId)));
      if (target.error) return target.error;
      const result = target.ctx ? patchRemoveNode(target.ctx, nodeId) : engineRemoveNode(target.data, nodeId, { patchFile: isPatchFile(session, canvasId) });
      return applyResult(session, canvasId, result);
    },

    updateNode(canvasId, nodeId, updates) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchUpdateNode(ctx, nodeId, updates)));
      if (target.error) return target.error;
      if (!target.ctx && isPatchFile(session, canvasId) && isBaseOwned(session, canvasId, nodeId)) {
        // Base not ready: a bare list would replace the base's once it loads (the ready path refuses it too).
        const held = target.data.nodes?.find((n) => n.id === nodeId) as { contains?: unknown } | undefined;
        const bare = Array.isArray(updates.contains) && !Array.isArray(held?.contains);
        if (bare) return { ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId } };
      }
      const result = target.ctx
        ? patchUpdateNode(target.ctx, nodeId, updates)
        : engineUpdateNode(target.data, nodeId, updates, getRegistry(session));
      return applyResult(session, canvasId, result);
    },

    updateNodePosition: (canvasId, nodeId, position) => moveNode(session, canvasId, nodeId, position),

    setMembership(canvasId, changes, positions) {
      const dry = (ctx: PatchCtx | undefined, data: Canvas) => (zoneId: string, contains: string[]) =>
        ctx ? patchUpdateNode(ctx, zoneId, { contains }) : engineUpdateNode(data, zoneId, { contains }, getRegistry(session));
      // Checked before ensureOwnPatch creates anything, then again on the real target.
      const target = resolveEdit(session, canvasId, (ctx) =>
        refuseMembership(session, canvasId, ctx.combined.canvas, changes, positions, dry(ctx, ctx.patch), true));
      if (target.error) return target.error;
      const view = target.ctx?.combined.canvas ?? target.data;
      const refused = refuseMembership(session, canvasId, view, changes, positions, dry(target.ctx, target.data), !!target.ctx);
      if (refused) return refused;

      const writes = membershipLists(view, changes).filter(([zoneId, contains]) => {
        const zone = (view.nodes ?? []).find((n) => n.id === zoneId) as { contains?: string[] } | undefined;
        return JSON.stringify(zone?.contains ?? []) !== JSON.stringify(contains);
      });
      if (writes.length === 0 && positions.size === 0) {
        return { ok: true, data: target.data, patches: [], inversePatches: [], warnings: [] };
      }

      const hs = session.history.getState();
      hs.beginBatch();
      try {
        let last: EngineResult = { ok: true, data: target.data, patches: [], inversePatches: [], warnings: [] };
        for (const [zoneId, contains] of writes) {
          // Each write changes the combined view, so the data and the context are read again.
          const current = session.file.getState().getCanvas(canvasId)!.data;
          const ctx = patchCtx(session, canvasId, current);
          last = applyResult(session, canvasId, dry(ctx, current)(zoneId, contains));
          if (!last.ok) return last;
        }
        for (const [nodeId, position] of positions) {
          last = moveNode(session, canvasId, nodeId, position);
          if (!last.ok) return last;
        }
        return last;
      } finally {
        hs.commitBatch();
      }
    },

    addEdge(canvasId, edge) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchAddEdge(ctx, { ...edge, add: true } as Edge)));
      if (target.error) return target.error;
      const stamped = created(session, canvasId, edge);
      const result = target.ctx ? patchAddEdge(target.ctx, stamped) : engineAddEdge(target.data, stamped, getRegistry(session));
      return applyResult(session, canvasId, result);
    },

    editJobs(canvasId, edit) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchJobEdit(ctx, edit)));
      if (target.error) return target.error;
      const registry = getRegistry(session) ?? NO_TYPES;
      const result = target.ctx ? patchJobEdit(target.ctx, edit) : applyJobEdit(target.data, edit, registry);
      return applyResult(session, canvasId, result);
    },

    removeEdge(canvasId, ref) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchRemoveEdge(ctx, ref)));
      if (target.error) return target.error;
      const result = target.ctx ? patchRemoveEdge(target.ctx, ref) : engineRemoveEdge(target.data, ref);
      return applyResult(session, canvasId, result);
    },

    updateEdge(canvasId, ref, updates) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchUpdateEdge(ctx, ref, updates)));
      if (target.error) return target.error;
      const result = target.ctx
        ? patchUpdateEdge(target.ctx, ref, updates)
        : engineUpdateEdge(target.data, ref, updates);
      return applyResult(session, canvasId, result);
    },

    addEntity(canvasId, entity) {
      const target = resolveEdit(session, canvasId, (ctx) => patchCheckNewEntity(ctx, entity.name));
      if (target.error) return target.error;
      const clash = target.ctx && patchCheckNewEntity(target.ctx, entity.name);
      if (clash) return clash;
      return applyResult(session, canvasId, engineAddEntity(target.data, created(session, canvasId, entity)));
    },

    removeEntity(canvasId, entityName) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchRemoveEntity(ctx, entityName)));
      if (target.error) return target.error;
      const result = target.ctx ? patchRemoveEntity(target.ctx, entityName) : engineRemoveEntity(target.data, entityName);
      return applyResult(session, canvasId, result);
    },

    updateEntity(canvasId, entityName, updates) {
      const target = resolveEdit(session, canvasId, (ctx) => failure(patchUpdateEntity(ctx, entityName, updates)));
      if (target.error) return target.error;
      const result = target.ctx
        ? patchUpdateEntity(target.ctx, entityName, updates)
        : engineUpdateEntity(target.data, entityName, updates);
      return applyResult(session, canvasId, result);
    },

    createSubsystem(parentCanvasId, input) {
      // 1. Resolve parent canvas; on a combined canvas the id must be new to it. A first edit in
      // a base subsystem creates its patch only once everything that can refuse this call has passed.
      const resolved = resolveEdit(session, parentCanvasId, (ctx) => {
        const clash = patchCheckNewId(ctx, input.id);
        if (clash) return clash;
        if (!getRegistry(session)?.resolve(input.type)) {
          return { ok: false, error: { code: 'UNKNOWN_SUBSYSTEM_TYPE' as const, type: input.type } };
        }
        const fileRefusal = refuseFileName(session, input.fileName);
        if (fileRefusal) return fileRefusal;
        // The bootstrap registers the canvases on the way here: a new subsystem may not take one of their ids.
        if (session.file.getState().project?.canvases.has(input.id) || session.base.getState().canvases.has(input.id)) {
          return { ok: false, error: { code: 'CANVAS_ALREADY_EXISTS' as const, canvasId: input.id } };
        }
        return null;
      });
      if (resolved.error) return resolved.error;
      const clash = resolved.ctx && patchCheckNewId(resolved.ctx, input.id);
      if (clash) return clash;
      // A subsystem with a base canvas's id would hide that canvas, wherever the base has it.
      if (session.file.getState().project?.extends && session.base.getState().canvases.has(input.id)) {
        return { ok: false, error: { code: 'CANVAS_ALREADY_EXISTS' as const, canvasId: input.id } };
      }

      // 2. Validate type against registry
      const registry = getRegistry(session);
      const nodeDef = registry?.resolve(input.type);
      if (!nodeDef) {
        return { ok: false, error: { code: 'UNKNOWN_SUBSYSTEM_TYPE' as const, type: input.type } };
      }
      const displayName = input.displayName ?? nodeDef.metadata.displayName;

      // 3. Register child canvas in fileStore (check canvas collision first), under a file name no file holds
      // A bootstrap above may have taken the requested name, so it is checked again.
      const fileRefusal = refuseFileName(session, input.fileName);
      if (fileRefusal) return fileRefusal;
      const fileName = input.fileName ?? patchFileName(`${input.id}.yaml`, input.id, nameTaken(session, true));
      const childData = {
        id: input.id,
        type: input.type,
        displayName,
        nodes: [] as Node[],
        edges: [] as Edge[],
      };
      const regResult = session.file.getState().registerCanvas(
        input.id,
        projectPath(fileName),
        childData,
      );
      if (!regResult.ok) {
        return { ok: false, error: regResult.error };
      }

      // 5. Add RefNode to parent canvas
      const refNode = created(session, parentCanvasId, { id: input.id, ref: fileName } as Node);
      const engineResult = engineAddNode(resolved.data, refNode, getRegistry(session));

      // 6. Apply result (marks parent dirty + pushes undo patches)
      const applied = applyResult(session, parentCanvasId, engineResult);

      // 7. Mark child dirty (for persistence on save)
      if (applied.ok) {
        session.file.getState().markDirty(input.id);
      }

      return applied;
    },
  }));
}

export const useGraphStore = sessionStore('graph');
