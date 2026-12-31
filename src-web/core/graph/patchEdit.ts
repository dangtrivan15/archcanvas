import { produceWithPatches } from 'immer';
import type { Canvas, Edge, EdgeEndpoint } from '@/types';
import { isAppend } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import type { NodeDefRegistry } from '@/core/registry/core';
import { parseTypeRef } from '@/core/registry/version';
import { APPEND_FIELDS, appendTo, canonical, matchEdgeEntry, touchesEdgeEndpoint } from '@/storage/patch';
import { edgeOrigin, entityOrigin, nodeOrigin, type Combined } from './combined';
import {
  addEdge as engineAddEdge,
  dropFromZoneLists,
  removeEdge as engineRemoveEdge,
  removeEntity as engineRemoveEntity,
  removeNode as engineRemoveNode,
  updateEdge as engineUpdateEdge,
  updateEntity as engineUpdateEntity,
  updateNode as engineUpdateNode,
  type EdgeRef,
  type EdgeUpdates,
  type EntityUpdates,
  type InlineNodeUpdates,
} from './engine';
import { applyJobEdit, type JobEdit } from './jobEdits';
import { jobsOf, NO_TYPES } from './jobs';
import type { EngineResult, EngineWarning } from './types';

/*
 * Edits made on the combined canvas of a project that extends another, written
 * as targeted changes to this project's patch file. Every function returns an
 * `EngineResult` over the patch canvas, so history and save points treat it as
 * any other edit.
 *
 * Every op is checked first by running the engine op on the combined canvas.
 * A base item (untouched by the patch, or changed by it) then gets an entry that
 * says only what differs from the base. An item the patch adds is edited on its
 * own `add: true` entry, as the engine edits any canvas.
 */

export interface PatchCtx {
  /** This project's patch for the canvas, as fileStore holds it. */
  patch: Canvas;
  /** The base canvas the patch applies to. */
  base: Canvas;
  /** `base` with `patch` applied. */
  combined: Combined;
  registry?: NodeDefRegistry;
}

type Obj = Record<string, unknown>;
type ListName = 'nodes' | 'edges' | 'entities';

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** A field the entry must not hold. */
const DROP = Symbol('drop');

/**
 * Whether a patch entry says anything beyond the keys that identify it. A `ref`
 * counts: it names this project's patch for a base subsystem.
 */
export function keepsEntry(entry: object, identity: readonly string[]): boolean {
  return Object.keys(entry).some((k) => !identity.includes(k));
}

// --- What an entry writes for one field ---

/** Nothing when the result is the base's value, `null` when it deletes the base's value. */
function scalarValue(baseValue: unknown, value: unknown): unknown {
  if (value === undefined || value === null) return baseValue === undefined ? DROP : null;
  return same(value, baseValue) ? DROP : value;
}

/** The items an `{ append }` adds to `base` to give `list`, or undefined when no append gives it. */
function appended(base: readonly unknown[], list: readonly unknown[]): unknown[] | undefined {
  if (list.length < base.length || base.some((item, i) => !same(item, list[i]))) return undefined;
  const rest = list.slice(base.length);
  return same(appendTo(base, rest), list) ? rest : undefined;
}

/**
 * A list equal to the base's is nothing (an empty list counts as none). A bare
 * list already in the entry stays bare. Otherwise a list that starts with the
 * base's appends the rest, and any other list replaces the base's.
 */
function listValue(baseValue: unknown, value: unknown, entryValue: unknown): unknown {
  const baseList = Array.isArray(baseValue) ? baseValue : [];
  if (!Array.isArray(value)) return baseList.length === 0 ? DROP : null;
  if (same(value, baseList)) return DROP;
  if (Array.isArray(entryValue)) return value;
  const rest = appended(baseList, value);
  return rest ? { append: rest } : value;
}

/**
 * `args`, compared key by key: a changed or added key is set, a key equal to the
 * base's is left out. Removing every arg is `args: null`. A patch file can't hold
 * `null` inside `args`, so removing some of the base's keys while others remain
 * can't be written; the first such key comes back as `refused`.
 */
function argsValue(baseValue: unknown, value: unknown): { value: unknown } | { refused: string } {
  const baseArgs = isObj(baseValue) ? baseValue : {};
  const args = isObj(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null)) : {};
  const removed = Object.keys(baseArgs).filter((k) => !Object.hasOwn(args, k));
  if (removed.length > 0) return Object.keys(args).length > 0 ? { refused: removed[0] } : { value: null };
  const changed = Object.entries(args).filter(([k, v]) => !Object.hasOwn(baseArgs, k) || !same(v, baseArgs[k]));
  return { value: changed.length > 0 ? Object.fromEntries(changed) : DROP };
}

/** The entry's value for `key` so that the merge over `baseItem` gives `after[key]`. */
function fieldValue(key: string, baseItem: object, after: object, entry: object | undefined, lists: readonly string[]): unknown {
  const b = (baseItem as Obj)[key];
  const a = (after as Obj)[key];
  return lists.includes(key) ? listValue(b, a, (entry as Obj | undefined)?.[key]) : scalarValue(b, a);
}

/** `updates` with each `{ append: xs }` made the list it gives over the base item's. */
function plainLists<T extends object>(updates: T, baseItem: object, fields: readonly string[]): T {
  const out = { ...updates } as Obj;
  for (const f of fields) {
    const v = out[f];
    if (!isAppend(v)) continue;
    const current = (baseItem as Obj)[f];
    out[f] = appendTo(Array.isArray(current) ? current : [], v.append);
  }
  return out as T;
}

// --- Writing an entry ---

/** Writes `value` to `entry[key]`, leaving alone whatever already holds it; `args` is reconciled key by key. */
function setField(entry: Obj, key: string, value: unknown): void {
  if (value === DROP) {
    if (Object.hasOwn(entry, key)) delete entry[key];
    return;
  }
  const current = entry[key];
  if (Object.hasOwn(entry, key) && same(current, value)) return;
  // Copies, so the patch never shares objects with the base or combined canvases.
  if (key === 'args' && isObj(current) && isObj(value)) {
    for (const k of Object.keys(current)) if (!Object.hasOwn(value, k)) delete current[k];
    for (const [k, v] of Object.entries(value)) if (!Object.hasOwn(current, k) || !same(current[k], v)) current[k] = structuredClone(v);
    return;
  }
  entry[key] = structuredClone(value);
}

/**
 * Sets `values` on entry `index` of the patch's `list`, or on a new entry from
 * `fresh` when `index` is -1. An entry left with only its `identity` keys is
 * deleted; a new one is added only when it says something.
 */
function writeEntry(
  ctx: PatchCtx,
  list: ListName,
  index: number,
  fresh: () => Obj,
  identity: readonly string[],
  values: [string, unknown][],
  warnings: EngineWarning[],
): EngineResult {
  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    const lists = draft as unknown as Record<ListName, Obj[] | undefined>;
    const entry = index === -1 ? fresh() : lists[list]![index];
    for (const [key, value] of values) setField(entry, key, value);
    if (index === -1) {
      if (keepsEntry(entry, identity)) (lists[list] ??= []).push(entry);
    } else if (!keepsEntry(entry, identity)) {
      lists[list]!.splice(index, 1);
    }
  });
  return { ok: true, data, patches, inversePatches, warnings };
}

/** Replaces entry `index` of the patch's `list` with `removal`, or appends it when `index` is -1. */
function writeRemoval(ctx: PatchCtx, list: ListName, index: number, removal: Obj, also?: (draft: Canvas) => void): EngineResult {
  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    const lists = draft as unknown as Record<ListName, Obj[] | undefined>;
    if (index === -1) (lists[list] ??= []).push(removal);
    else lists[list]![index] = removal;
    also?.(draft as Canvas);
  });
  return { ok: true, data, patches, inversePatches, warnings: [] };
}

const isAdd = (e: object) => (e as Obj).add === true;

/**
 * The `add: true` entry of the patch's `list` that `matches`, or -1: the entry
 * `applyPatch` applied for an item this project added. An item is edited there,
 * not on the first entry with its id or name, which may remove a base item of
 * the same name.
 */
function addedIndex(patch: Canvas, list: ListName, matches: (e: Obj) => boolean): number {
  return ((patch as unknown as Record<ListName, Obj[] | undefined>)[list] ?? []).findIndex((e) => isAdd(e) && matches(e));
}

/** Changes the patch's `list` in place; for an entry of an item this project added. */
function changeList(
  ctx: PatchCtx,
  list: ListName,
  change: (entries: Obj[], draft: Canvas) => void,
  warnings: EngineWarning[],
): EngineResult {
  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    change((draft as unknown as Record<ListName, Obj[]>)[list], draft as Canvas);
  });
  return { ok: true, data, patches, inversePatches, warnings };
}

/**
 * Drops `id` from every patch node entry's `contains` and `acceptsFrom` (a plain list
 * or `{ append }`). An `{ append }`
 * that empties becomes `[]` when the base has no list there (so the node stays a zone
 * and an `acceptsFrom` stays closed), else loses its key. A base entry left with only
 * its id is removed, as `writeEntry` does.
 */
function scrubZoneRefs(nodes: Obj[], id: string, base: Canvas): void {
  const baseHas = (nodeId: string, field: 'contains' | 'acceptsFrom') =>
    (base.nodes ?? []).find((n) => n.id === nodeId)?.[field] != null;
  // A bare list left equal to the base's list is kept on purpose: a bare list in a patch means
  // "exactly these", and it keeps that meaning if the base list grows later.
  for (const nodeId of dropFromZoneLists(nodes, id, (n, f) => !baseHas(n, f))) {
    const i = nodes.findIndex((n) => n.id === nodeId && !isAdd(n) && !keepsEntry(n, ['id']));
    if (i !== -1) nodes.splice(i, 1);
  }
}

/** Drops every edge entry with an end on node `id`, or on a node inside it. */
function dropEdgesTouching(draft: Canvas, id: string): void {
  const touches = (e: Pick<Edge, 'from' | 'to'>) => touchesEdgeEndpoint(e.from.node, id) || touchesEdgeEndpoint(e.to.node, id);
  if ((draft.edges ?? []).some(touches)) draft.edges = draft.edges!.filter((e) => !touches(e));
}

// --- Nodes ---

/** The patch entry that changes base node `id`: the first one without `add`. */
const nodeEntryIndex = (patch: Canvas, id: string) => (patch.nodes ?? []).findIndex((n) => n.id === id && !isAdd(n));

export function patchUpdateNode(ctx: PatchCtx, nodeId: string, updates: InlineNodeUpdates): EngineResult {
  const notFound: EngineResult = { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
  if (nodeOrigin(ctx.combined, nodeId) === 'added') {
    const checked = engineUpdateNode(ctx.combined.canvas, nodeId, updates, ctx.registry);
    if (!checked.ok) return checked;
    const index = addedIndex(ctx.patch, 'nodes', (n) => n.id === nodeId);
    if (index === -1) return notFound;
    return changeList(ctx, 'nodes', (nodes) => Object.assign(nodes[index], updates), checked.warnings);
  }

  const baseNode = (ctx.base.nodes ?? []).find((n) => n.id === nodeId);
  const checked = engineUpdateNode(ctx.combined.canvas, nodeId, plainLists(updates, baseNode ?? {}, APPEND_FIELDS.node), ctx.registry);
  if (!checked.ok) return checked;
  if (!baseNode) return notFound;
  if ('position' in updates) return { ok: false, error: { code: 'BASE_NODE_POSITION', nodeId } };

  const after = (checked.data.nodes ?? []).find((n) => n.id === nodeId)!;
  const index = nodeEntryIndex(ctx.patch, nodeId);
  const entry = index === -1 ? undefined : ctx.patch.nodes![index];
  const values: [string, unknown][] = [];
  for (const key of Object.keys(updates)) {
    if (key !== 'args') {
      values.push([key, fieldValue(key, baseNode, after, entry, APPEND_FIELDS.node)]);
      continue;
    }
    const args = argsValue((baseNode as Obj).args, (after as Obj).args);
    if ('refused' in args) return { ok: false, error: { code: 'BASE_ARG_REMOVAL', nodeId, arg: args.refused } };
    values.push([key, args.value]);
  }
  // A patch can only add to the base's list. A bare list the entry already holds is the author's own replacement.
  const replaced = values.find(([k, v]) => k === 'contains' && v !== DROP && !isAppend(v) && !Array.isArray((entry as Obj | undefined)?.contains));
  if (replaced) return { ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId } };
  return writeEntry(ctx, 'nodes', index, () => ({ id: nodeId }), ['id'], values, checked.warnings);
}

/**
 * A base node's entry becomes exactly `{ id, remove: true }`, every edge entry
 * with an end on the node is dropped, and the patch's own zone lists
 * forget it, as a delete without the base does (`removeNode` with `patchFile`). The
 * combined canvas drops the base's own edges and list entries for it.
 */
export function patchRemoveNode(ctx: PatchCtx, nodeId: string): EngineResult {
  const checked = engineRemoveNode(ctx.combined.canvas, nodeId);
  if (!checked.ok) return checked;

  if (nodeOrigin(ctx.combined, nodeId) === 'added') {
    const index = addedIndex(ctx.patch, 'nodes', (n) => n.id === nodeId);
    if (index === -1) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
    return changeList(ctx, 'nodes', (nodes, draft) => {
      nodes.splice(index, 1);
      scrubZoneRefs(nodes, nodeId, ctx.base);
      dropEdgesTouching(draft, nodeId);
    }, []);
  }
  return writeRemoval(ctx, 'nodes', nodeEntryIndex(ctx.patch, nodeId), { id: nodeId, remove: true }, (draft) => {
    scrubZoneRefs(draft.nodes as unknown as Obj[], nodeId, ctx.base);
    dropEdgesTouching(draft, nodeId);
  });
}

/** `DUPLICATE_NODE_ID` when the combined canvas already shows a node `id`, else null. */
export function patchCheckNewId(ctx: PatchCtx, id: string): EngineResult | null {
  return (ctx.combined.canvas.nodes ?? []).some((n) => n.id === id)
    ? { ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: id } }
    : null;
}

// --- Jobs ---

/** The existing nodes a job edit changes. */
function jobEditNodes(edit: JobEdit): string[] {
  switch (edit.kind) {
    case 'merge':
      return [edit.boxId, edit.stackId];
    case 'move':
      return [edit.fromId, edit.toId];
    case 'split':
    case 'rename':
      return [edit.nodeId];
  }
}

/**
 * A job edit on nodes this project added, made on their `add: true` entries.
 * Such a node has only edges the project added, since a base can't name it, so no
 * base entry changes. A base node's jobs and arrows live in the base, and the edit
 * is refused. A split's new box is an addition, and its id is checked against the
 * base's nodes too. With no registry loaded no type implements anything, so a
 * merge or a move is refused as `JOB_NOT_IMPLEMENTED`. So is a split: without the
 * node type's own ports it can't tell which arrows reach the job. A rename needs no types.
 */
export function patchJobEdit(ctx: PatchCtx, edit: JobEdit): EngineResult {
  const nodes = ctx.combined.canvas.nodes ?? [];
  for (const id of jobEditNodes(edit)) {
    if (!nodes.some((n) => n.id === id)) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: id } };
    if (nodeOrigin(ctx.combined, id) !== 'added') return { ok: false, error: { code: 'BASE_NODE_JOBS', nodeId: id } };
  }
  if (edit.kind === 'split' && edit.zoneId != null && !nodes.some((n) => n.id === edit.zoneId)) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: edit.zoneId } };
  }
  if (!ctx.registry && edit.kind === 'split') {
    const split = jobsOf(nodes.find((n) => n.id === edit.nodeId)!).find((j) => j.name === edit.job);
    if (split) return { ok: false, error: { code: 'JOB_NOT_IMPLEMENTED', nodeId: edit.nodeId, type: parseTypeRef(split.type).typeKey } };
  }
  const result = applyJobEdit(ctx.patch, edit, ctx.registry ?? NO_TYPES, { patchFile: true });
  return result.ok && edit.kind === 'split' ? (patchCheckNewId(ctx, edit.newId) ?? result) : result;
}

// --- Edges ---
//
// An edge is found by its exact ends, ports and jobs included, as the engine finds it. A
// patch can hold several entries between the same two nodes (one per base edge
// with ports, or a removal next to an addition), so edge entries are found the same way.

const keyOf = (e: Pick<Edge, 'from' | 'to'>) => edgeKeyOf(e.from, e.to);
const endpoint = (p: EdgeEndpoint): EdgeEndpoint => ({
  node: p.node,
  ...(p.job === undefined ? {} : { job: p.job }),
  ...(p.port === undefined ? {} : { port: p.port }),
});
const sameEdge = (ref: EdgeRef) => (e: Pick<Edge, 'from' | 'to'>) => keyOf(e) === keyOf(ref);

interface EdgeEntries {
  /** Edge key -> the patch entry that changes that edge. */
  changes: Map<string, number>;
  /** Edge key -> the patch entry that removes that edge. */
  removals: Map<string, number>;
}

/**
 * Which patch edge entry applies to which edge. It replays how `applyPatch`
 * matches entries in order, so with several edges between two nodes each entry
 * is tied to the edge it really changes or removes.
 */
function edgeEntries(ctx: PatchCtx): EdgeEntries {
  const out: EdgeEntries = { changes: new Map(), removals: new Map() };
  const baseIds = new Set((ctx.base.nodes ?? []).map((n) => n.id));
  const removed = (ctx.patch.nodes ?? [])
    .filter((n) => (n as Obj).remove === true && !isAdd(n) && baseIds.has(n.id))
    .map((n) => n.id);
  let edges: Pick<Edge, 'from' | 'to'>[] = (ctx.base.edges ?? []).filter(
    (e) => !removed.some((id) => touchesEdgeEndpoint(e.from.node, id) || touchesEdgeEndpoint(e.to.node, id)),
  );
  const entries = ctx.patch.edges ?? [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const remove = (entry as Obj).remove === true;
    if (isAdd(entry)) {
      if (!remove && !edges.some((e) => keyOf(e) === keyOf(entry))) edges = [...edges, entry];
      continue;
    }
    const { index } = matchEdgeEntry(entry, edges);
    if (index === -1) continue;
    const key = keyOf(edges[index]);
    if (remove) {
      if (!out.removals.has(key)) out.removals.set(key, i);
      edges = edges.filter((_, j) => j !== index);
    } else if (!out.changes.has(key)) {
      out.changes.set(key, i);
    }
  }
  return out;
}

export function patchUpdateEdge(ctx: PatchCtx, ref: EdgeRef, updates: EdgeUpdates): EngineResult {
  const notFound: EngineResult = { ok: false, error: { code: 'EDGE_NOT_FOUND', from: ref.from.node, to: ref.to.node } };
  const edge = (ctx.combined.canvas.edges ?? []).find(sameEdge(ref));
  if (!edge) return notFound;
  const key = keyOf(edge);

  if (edgeOrigin(ctx.combined, key) === 'added') {
    const index = addedIndex(ctx.patch, 'edges', (e) => keyOf(e as unknown as Edge) === key);
    if (index === -1) return notFound;
    return changeList(ctx, 'edges', (edges) => Object.assign(edges[index], updates), []);
  }

  const baseEdge = (ctx.base.edges ?? []).find((e) => keyOf(e) === key);
  if (!baseEdge) return notFound;
  const checked = engineUpdateEdge(ctx.combined.canvas, ref, plainLists(updates, baseEdge, APPEND_FIELDS.edge));
  if (!checked.ok) return checked;
  const after = (checked.data.edges ?? []).find(sameEdge(ref))!;
  const index = edgeEntries(ctx).changes.get(key) ?? -1;
  const entry = index === -1 ? undefined : ctx.patch.edges![index];
  const values = Object.keys(updates).map((k): [string, unknown] => [k, fieldValue(k, baseEdge, after, entry, APPEND_FIELDS.edge)]);
  // The entry carries the base edge's jobs and ports, so it matches that edge exactly.
  const fresh = () => ({ from: endpoint(baseEdge.from), to: endpoint(baseEdge.to) });
  return writeEntry(ctx, 'edges', index, fresh, ['from', 'to'], values, checked.warnings);
}

/**
 * Removes the edge `ref` names, as the engine does: a base edge gets
 * `{ from, to, remove: true }` with its own jobs and ports, and an added edge's entry is
 * dropped.
 */
export function patchRemoveEdge(ctx: PatchCtx, ref: EdgeRef): EngineResult {
  const checked = engineRemoveEdge(ctx.combined.canvas, ref);
  if (!checked.ok) return checked;

  const keys = (ctx.combined.canvas.edges ?? []).filter(sameEdge(ref)).map(keyOf);
  const dropped = new Set(keys.filter((k) => edgeOrigin(ctx.combined, k) === 'added'));
  const changes = edgeEntries(ctx).changes;
  const removals = keys.flatMap((k) => {
    const b = (ctx.base.edges ?? []).find((e) => keyOf(e) === k);
    if (dropped.has(k) || !b) return [];
    return [{ index: changes.get(k) ?? -1, entry: { from: endpoint(b.from), to: endpoint(b.to), remove: true } as Edge }];
  });

  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    for (const r of removals) if (r.index !== -1) draft.edges![r.index] = r.entry;
    if (dropped.size > 0) draft.edges = (draft.edges ?? []).filter((e) => !(isAdd(e) && dropped.has(keyOf(e))));
    for (const r of removals) if (r.index === -1) (draft.edges ??= []).push(r.entry);
  });
  return { ok: true, data, patches, inversePatches, warnings: [] };
}

/**
 * Adds `edge` (already marked `add: true`), checked on the combined canvas,
 * where either end may be a base node. Drawing again a base edge this patch
 * removed, with the same ports, deletes the removal instead, so the base edge is
 * back as the base has it.
 */
export function patchAddEdge(ctx: PatchCtx, edge: Edge): EngineResult {
  const checked = engineAddEdge(ctx.combined.canvas, edge, ctx.registry);
  if (!checked.ok) return checked;
  const key = keyOf(edge);
  const removal = (ctx.base.edges ?? []).some((e) => keyOf(e) === key) ? edgeEntries(ctx).removals.get(key) : undefined;
  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    if (removal !== undefined) draft.edges!.splice(removal, 1);
    else (draft.edges ??= []).push(edge);
  });
  return { ok: true, data, patches, inversePatches, warnings: checked.warnings };
}

// --- Entities ---

const entityEntryIndex = (patch: Canvas, name: string) =>
  (patch.entities ?? []).findIndex((e) => e.name === name && !isAdd(e));

export function patchUpdateEntity(ctx: PatchCtx, name: string, updates: EntityUpdates): EngineResult {
  const notFound: EngineResult = { ok: false, error: { code: 'ENTITY_NOT_FOUND', name } };
  if (entityOrigin(ctx.combined, name) === 'added') {
    const checked = engineUpdateEntity(ctx.combined.canvas, name, updates);
    if (!checked.ok) return checked;
    const index = addedIndex(ctx.patch, 'entities', (e) => e.name === name);
    if (index === -1) return notFound;
    return changeList(ctx, 'entities', (entities) => Object.assign(entities[index], updates), []);
  }

  const baseEntity = (ctx.base.entities ?? []).find((e) => e.name === name);
  const checked = engineUpdateEntity(ctx.combined.canvas, name, plainLists(updates, baseEntity ?? {}, APPEND_FIELDS.entity));
  if (!checked.ok) return checked;
  if (!baseEntity) return notFound;

  const after = (checked.data.entities ?? []).find((e) => e.name === name)!;
  const index = entityEntryIndex(ctx.patch, name);
  const entry = index === -1 ? undefined : ctx.patch.entities![index];
  const values = Object.keys(updates).map((k): [string, unknown] => [k, fieldValue(k, baseEntity, after, entry, APPEND_FIELDS.entity)]);
  return writeEntry(ctx, 'entities', index, () => ({ name }), ['name'], values, checked.warnings);
}

export function patchRemoveEntity(ctx: PatchCtx, name: string): EngineResult {
  const checked = engineRemoveEntity(ctx.combined.canvas, name);
  if (!checked.ok) return checked;

  if (entityOrigin(ctx.combined, name) === 'added') {
    const index = addedIndex(ctx.patch, 'entities', (e) => e.name === name);
    if (index === -1) return { ok: false, error: { code: 'ENTITY_NOT_FOUND', name } };
    return changeList(ctx, 'entities', (entities) => entities.splice(index, 1), []);
  }
  return writeRemoval(ctx, 'entities', entityEntryIndex(ctx.patch, name), { name, remove: true });
}

/** `DUPLICATE_ENTITY` when the combined canvas already shows an entity `name`, else null. */
export function patchCheckNewEntity(ctx: PatchCtx, name: string): EngineResult | null {
  return (ctx.combined.canvas.entities ?? []).some((e) => e.name === name)
    ? { ok: false, error: { code: 'DUPLICATE_ENTITY', name } }
    : null;
}
