import { produceWithPatches } from 'immer';
import type { Canvas, Edge, EdgeEndpoint } from '@/types';
import { isAppend } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import type { NodeDefRegistry } from '@/core/registry/core';
import { APPEND_FIELDS, appendTo, canonical, matchEdgeEntry, touchesEdgeEndpoint } from '@/storage/patch';
import { edgeOrigin, entityOrigin, nodeOrigin, type Combined } from './combined';
import {
  addEdge as engineAddEdge,
  removeEdge as engineRemoveEdge,
  removeEntity as engineRemoveEntity,
  removeNode as engineRemoveNode,
  updateEdge as engineUpdateEdge,
  updateEntity as engineUpdateEntity,
  updateNode as engineUpdateNode,
  type EdgeUpdates,
  type EntityUpdates,
  type InlineNodeUpdates,
} from './engine';
import type { EngineResult, EngineWarning } from './types';

/*
 * Edits made on the combined canvas of a project that extends another, written
 * as targeted changes to this project's patch file. Every function returns an
 * `EngineResult` over the patch canvas, so history and save points treat it as
 * any other edit.
 *
 * A base item (untouched by the patch, or changed by it) is checked by running
 * the engine op on the combined canvas. Its entry then says only what differs
 * from the base. An item the patch adds is edited on the patch as before.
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
  if (key === 'args' && isObj(current) && isObj(value)) {
    for (const k of Object.keys(current)) if (!Object.hasOwn(value, k)) delete current[k];
    for (const [k, v] of Object.entries(value)) if (!Object.hasOwn(current, k) || !same(current[k], v)) current[k] = v;
    return;
  }
  // A copy, so the patch never shares objects with the base or combined canvases.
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

// --- Nodes ---

/** The patch entry that changes base node `id`: the first one without `add`. */
const nodeEntryIndex = (patch: Canvas, id: string) =>
  (patch.nodes ?? []).findIndex((n) => n.id === id && (n as Obj).add !== true);

export function patchUpdateNode(ctx: PatchCtx, nodeId: string, updates: InlineNodeUpdates): EngineResult {
  if (nodeOrigin(ctx.combined, nodeId) === 'added') return engineUpdateNode(ctx.patch, nodeId, updates, ctx.registry);

  const baseNode = (ctx.base.nodes ?? []).find((n) => n.id === nodeId);
  const checked = engineUpdateNode(ctx.combined.canvas, nodeId, plainLists(updates, baseNode ?? {}, APPEND_FIELDS.node), ctx.registry);
  if (!checked.ok) return checked;
  if (!baseNode) return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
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
  return writeEntry(ctx, 'nodes', index, () => ({ id: nodeId }), ['id'], values, checked.warnings);
}

/**
 * A base node's entry becomes exactly `{ id, remove: true }`, and every edge
 * entry with an end on the node is dropped; the combined canvas drops the base's
 * own edges to it.
 */
export function patchRemoveNode(ctx: PatchCtx, nodeId: string): EngineResult {
  if (nodeOrigin(ctx.combined, nodeId) === 'added') return engineRemoveNode(ctx.patch, nodeId);

  const checked = engineRemoveNode(ctx.combined.canvas, nodeId);
  if (!checked.ok) return checked;
  const touches = (e: Pick<Edge, 'from' | 'to'>) =>
    touchesEdgeEndpoint(e.from.node, nodeId) || touchesEdgeEndpoint(e.to.node, nodeId);
  return writeRemoval(ctx, 'nodes', nodeEntryIndex(ctx.patch, nodeId), { id: nodeId, remove: true }, (draft) => {
    if ((draft.edges ?? []).some(touches)) draft.edges = draft.edges!.filter((e) => !touches(e));
  });
}

/** `DUPLICATE_NODE_ID` when the combined canvas already shows a node `id`, else null. */
export function patchCheckNewId(ctx: PatchCtx, id: string): EngineResult | null {
  return (ctx.combined.canvas.nodes ?? []).some((n) => n.id === id)
    ? { ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: id } }
    : null;
}

// --- Edges ---
//
// The engine finds an edge by its two nodes alone. A patch can hold several
// entries between the same two nodes (one per base edge with ports, or a removal
// next to an addition), so edge entries are found here by the exact edge.

const keyOf = (e: Pick<Edge, 'from' | 'to'>) => edgeKeyOf(e.from.node, e.from.port, e.to.node, e.to.port);
const endpoint = (p: EdgeEndpoint): EdgeEndpoint => (p.port === undefined ? { node: p.node } : { node: p.node, port: p.port });
const between = (from: string, to: string) => (e: Pick<Edge, 'from' | 'to'>) => e.from.node === from && e.to.node === to;
const isAdd = (e: object) => (e as Obj).add === true;

/**
 * The patch's edge entry that changes base edge `key`, or -1. It replays how
 * `applyPatch` matches entries in order, so the entry found is the one that applies.
 */
function edgeEntryIndex(ctx: PatchCtx, key: string): number {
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
    if (remove) edges = edges.filter((_, j) => j !== index);
    else if (keyOf(edges[index]) === key) return i;
  }
  return -1;
}

/** The patch's `add: true` entry for edge `key`, or -1. */
const addedEdgeIndex = (patch: Canvas, key: string) =>
  (patch.edges ?? []).findIndex((e) => isAdd(e) && keyOf(e) === key);

export function patchUpdateEdge(ctx: PatchCtx, from: string, to: string, updates: EdgeUpdates): EngineResult {
  const notFound: EngineResult = { ok: false, error: { code: 'EDGE_NOT_FOUND', from, to } };
  const edge = (ctx.combined.canvas.edges ?? []).find(between(from, to));
  if (!edge) return notFound;
  const key = keyOf(edge);

  if (edgeOrigin(ctx.combined, key) === 'added') {
    const index = addedEdgeIndex(ctx.patch, key);
    if (index === -1) return notFound;
    const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
      Object.assign(draft.edges![index], updates);
    });
    return { ok: true, data, patches, inversePatches, warnings: [] };
  }

  const baseEdge = (ctx.base.edges ?? []).find((e) => keyOf(e) === key);
  if (!baseEdge) return notFound;
  const checked = engineUpdateEdge(ctx.combined.canvas, from, to, plainLists(updates, baseEdge, APPEND_FIELDS.edge));
  if (!checked.ok) return checked;
  const after = (checked.data.edges ?? []).find(between(from, to))!;
  const index = edgeEntryIndex(ctx, key);
  const entry = index === -1 ? undefined : ctx.patch.edges![index];
  const values = Object.keys(updates).map((k): [string, unknown] => [k, fieldValue(k, baseEdge, after, entry, APPEND_FIELDS.edge)]);
  // The entry carries the base edge's ports, so it matches that edge exactly.
  const fresh = () => ({ from: endpoint(baseEdge.from), to: endpoint(baseEdge.to) });
  return writeEntry(ctx, 'edges', index, fresh, ['from', 'to'], values, checked.warnings);
}

/**
 * Removes every edge between `from` and `to`, as the engine does: a base edge
 * gets `{ from, to, remove: true }` with its own ports, and an added edge's
 * entry is dropped.
 */
export function patchRemoveEdge(ctx: PatchCtx, from: string, to: string): EngineResult {
  const checked = engineRemoveEdge(ctx.combined.canvas, from, to);
  if (!checked.ok) return checked;

  const keys = (ctx.combined.canvas.edges ?? []).filter(between(from, to)).map(keyOf);
  const dropped = new Set(keys.filter((k) => edgeOrigin(ctx.combined, k) === 'added'));
  const removals = keys.flatMap((k) => {
    const b = (ctx.base.edges ?? []).find((e) => keyOf(e) === k);
    if (dropped.has(k) || !b) return [];
    return [{ index: edgeEntryIndex(ctx, k), entry: { from: endpoint(b.from), to: endpoint(b.to), remove: true } as Edge }];
  });

  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    for (const r of removals) if (r.index !== -1) draft.edges![r.index] = r.entry;
    if (dropped.size > 0) draft.edges = (draft.edges ?? []).filter((e) => !(isAdd(e) && dropped.has(keyOf(e))));
    for (const r of removals) if (r.index === -1) (draft.edges ??= []).push(r.entry);
  });
  return { ok: true, data, patches, inversePatches, warnings: [] };
}

/**
 * Adds `edge` (already marked `add: true`) to the patch. It is checked on the
 * combined canvas, where either end may be a base node. Like the engine on any
 * canvas, it is refused when the patch already holds an entry between the same
 * two nodes, such as the removal of a base edge.
 */
export function patchAddEdge(ctx: PatchCtx, edge: Edge): EngineResult {
  const checked = engineAddEdge(ctx.combined.canvas, edge, ctx.registry);
  if (!checked.ok) return checked;
  if ((ctx.patch.edges ?? []).some(between(edge.from.node, edge.to.node))) {
    return { ok: false, error: { code: 'DUPLICATE_EDGE', from: edge.from.node, to: edge.to.node } };
  }
  const [data, patches, inversePatches] = produceWithPatches(ctx.patch, (draft) => {
    (draft.edges ??= []).push(edge);
  });
  return { ok: true, data, patches, inversePatches, warnings: checked.warnings };
}

// --- Entities ---

const entityEntryIndex = (patch: Canvas, name: string) =>
  (patch.entities ?? []).findIndex((e) => e.name === name && !isAdd(e));

export function patchUpdateEntity(ctx: PatchCtx, name: string, updates: EntityUpdates): EngineResult {
  if (entityOrigin(ctx.combined, name) === 'added') return engineUpdateEntity(ctx.patch, name, updates);

  const baseEntity = (ctx.base.entities ?? []).find((e) => e.name === name);
  const checked = engineUpdateEntity(ctx.combined.canvas, name, plainLists(updates, baseEntity ?? {}, APPEND_FIELDS.entity));
  if (!checked.ok) return checked;
  if (!baseEntity) return { ok: false, error: { code: 'ENTITY_NOT_FOUND', name } };

  const after = (checked.data.entities ?? []).find((e) => e.name === name)!;
  const index = entityEntryIndex(ctx.patch, name);
  const entry = index === -1 ? undefined : ctx.patch.entities![index];
  const values = Object.keys(updates).map((k): [string, unknown] => [k, fieldValue(k, baseEntity, after, entry, APPEND_FIELDS.entity)]);
  return writeEntry(ctx, 'entities', index, () => ({ name }), ['name'], values, checked.warnings);
}

export function patchRemoveEntity(ctx: PatchCtx, name: string): EngineResult {
  if (entityOrigin(ctx.combined, name) === 'added') return engineRemoveEntity(ctx.patch, name);

  const checked = engineRemoveEntity(ctx.combined.canvas, name);
  if (!checked.ok) return checked;
  return writeRemoval(ctx, 'entities', entityEntryIndex(ctx.patch, name), { name, remove: true });
}

/** `DUPLICATE_ENTITY` when the combined canvas already shows an entity `name`, else null. */
export function patchCheckNewEntity(ctx: PatchCtx, name: string): EngineResult | null {
  return (ctx.combined.canvas.entities ?? []).some((e) => e.name === name)
    ? { ok: false, error: { code: 'DUPLICATE_ENTITY', name } }
    : null;
}
