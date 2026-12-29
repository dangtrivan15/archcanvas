import type { Canvas, Edge, Entity, Node, PatchCanvas } from '../types';
import { edgeKeyOf } from '../types/edgeKey';
import { isAppend } from '../types/schema';
import type { LoadIssue } from './fileResolver';

export type Origin = 'base' | 'added' | 'replaced' | 'enriched';

/** `project` is the last project that touched the item. */
export interface Touch {
  origin: Origin;
  project: string;
  /** The base node's type, set when origin is 'replaced'. */
  previousType?: string;
}

/**
 * Who wrote a path field: one project for the whole field, or, after an append,
 * one project per entry of the resolved list, index by index. Read it with `ownerAt`.
 */
export type PathOwner = string | string[];

/** The project that wrote entry `index` of a path field; any index of a field one project owns whole. */
export function ownerAt(owner: PathOwner | undefined, index: number): string | undefined {
  return Array.isArray(owner) ? owner[index] : owner;
}

export interface CanvasProvenance {
  nodes: Map<string, Touch>;
  /** Keyed by edgeKeyOf(from, to). */
  edges: Map<string, Touch>;
  entities: Map<string, Touch>;
  /** Per node id: 'codeRefs' | 'decision' | 'enforcedBy' -> who wrote it. */
  pathFields: Map<string, Map<string, PathOwner>>;
  /** Edge key -> who wrote enforcedBy. */
  edgePathFields: Map<string, PathOwner>;
  /** Entity name -> who wrote codeRefs. */
  entityPathFields: Map<string, PathOwner>;
  /** Canvas-level path fields ('codeRefs') -> who wrote them. */
  rootPathFields: Map<string, PathOwner>;
}

export interface PatchResult {
  canvas: Canvas;
  provenance: CanvasProvenance;
  issues: LoadIssue[];
  /** Base ref node id -> this project's patch file for that subsystem. */
  patchRefs: Map<string, string>;
  /** Added ref node id -> full canvas file in the extending project. */
  addedRefs: Map<string, string>;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A key's value only when the object holds it itself: a value reached through a prototype never steers a patch. */
const own = (o: object, key: string): unknown => (Object.hasOwn(o, key) ? (o as Obj)[key] : undefined);

/** RFC 7386 JSON Merge Patch. Pure: neither input is mutated. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isObj(patch)) return patch;
  const out: Obj = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    // Assigning '__proto__' would set the result's prototype rather than a field.
    if (k === '__proto__') continue;
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

export const PATH_FIELDS = ['codeRefs', 'decision', 'enforcedBy', 'jobs'] as const;

const edgeKey = (e: Edge) => edgeKeyOf(e.from, e.to);

/** Provenance for a canvas `project` wrote whole: every item and every path field it holds is `project`'s. */
export function baseProvenance(canvas: Canvas, project: string): CanvasProvenance {
  const touch = (): Touch => ({ origin: 'base', project });
  const pathFields = new Map<string, Map<string, PathOwner>>();
  for (const n of canvas.nodes ?? []) {
    const fields = PATH_FIELDS.filter((f) => (n as Obj)[f] != null);
    if (fields.length > 0) pathFields.set(n.id, new Map(fields.map((f) => [f, project])));
  }
  const ownedBy = <T>(items: T[] | undefined, writes: (t: T) => boolean, key: (t: T) => string) =>
    new Map<string, PathOwner>((items ?? []).filter(writes).map((t) => [key(t), project]));
  return {
    nodes: new Map((canvas.nodes ?? []).map((n) => [n.id, touch()])),
    edges: new Map((canvas.edges ?? []).map((e) => [edgeKey(e), touch()])),
    entities: new Map((canvas.entities ?? []).map((e) => [e.name, touch()])),
    pathFields,
    edgePathFields: ownedBy(canvas.edges, (e) => e.enforcedBy != null, edgeKey),
    entityPathFields: ownedBy(canvas.entities, (e) => e.codeRefs != null, (e) => e.name),
    rootPathFields: new Map<string, PathOwner>(canvas.codeRefs != null ? [['codeRefs', project]] : []),
  };
}

function cloneProvenance(p: CanvasProvenance): CanvasProvenance {
  return {
    nodes: new Map(p.nodes),
    edges: new Map(p.edges),
    entities: new Map(p.entities),
    pathFields: new Map([...p.pathFields].map(([k, v]) => [k, new Map(v)])),
    edgePathFields: new Map(p.edgePathFields),
    entityPathFields: new Map(p.entityPathFields),
    rootPathFields: new Map(p.rootPathFields),
  };
}

// --- `{ append }` on list fields (patch files only; the schema admits it nowhere else) ---

/**
 * The list fields that take `{ append }`, per kind of patch entry. `trustLevels` is
 * ordered, so it never does. The schema decides where `{ append }` is valid; every
 * node list is expanded here, for inline and ref entries alike, so no `{ append }`
 * object ever reaches the resolved view.
 */
export const APPEND_FIELDS = {
  node: ['codeRefs', 'notes', 'contains', 'acceptsFrom', 'enforcedBy', 'jobs'],
  edge: ['notes', 'entities', 'enforcedBy'],
  entity: ['codeRefs'],
  canvas: ['codeRefs', 'notes'],
} as const;

/** The same text for structurally equal values, whatever their key order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'undefined';
}

/** `list` followed by each item of `items` it doesn't already hold, compared by `canonical`; what `{ append: items }` gives over `list`. */
export function appendTo(list: readonly unknown[], items: readonly unknown[]): unknown[] {
  const out = [...list];
  const seen = new Set(out.map(canonical));
  for (const item of items) {
    const key = canonical(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

interface Expanded {
  entry: Obj;
  /** Field -> how many entries its list had before the append. Only appended fields are here. */
  kept: Map<string, number>;
}

/**
 * `entry` with each `{ append: xs }` among `fields` made a plain list: `target`'s
 * list (or [] when it has none) followed by each item of xs not already in it.
 * Runs before `mergePatch`, which then replaces the list as usual.
 */
function expandAppends(target: Obj, entry: Obj, fields: readonly string[]): Expanded {
  const out = { ...entry };
  const kept = new Map<string, number>();
  for (const field of fields) {
    const value = own(entry, field);
    if (!isAppend(value)) continue;
    const current = own(target, field);
    const list = Array.isArray(current) ? current : [];
    kept.set(field, list.length);
    out[field] = appendTo(list, value.append);
  }
  return { entry: out, kept };
}

/**
 * Records who owns a path field once `project` wrote `value` to it: nobody after
 * `null`, `project` alone for a plain value, and after an append the first `kept`
 * entries keep their owners while the new ones are `project`'s.
 */
function setOwner(
  owners: Map<string, PathOwner>,
  key: string,
  value: unknown,
  kept: number | undefined,
  project: string,
): void {
  if (value === undefined) return;
  if (value === null) {
    owners.delete(key);
    return;
  }
  if (kept === undefined) {
    owners.set(key, project);
    return;
  }
  const total = Array.isArray(value) ? value.length : kept;
  if (total === kept) return;
  const prev = owners.get(key);
  const before = Array.from({ length: kept }, (_, i) => ownerAt(prev, i));
  // Entries whose owner was never recorded leave the field unowned, so any project in the chain may hold them.
  if (before.some((o) => o === undefined)) {
    owners.delete(key);
    return;
  }
  const all = [...(before as string[]), ...Array<string>(total - kept).fill(project)];
  owners.set(key, all.every((o) => o === all[0]) ? all[0] : all);
}

/** Drops the patch-only `remove` and `add` keys (and optionally others) from an entry. */
function without<T extends object>(entry: T, ...keys: string[]): Obj {
  const out = { ...entry } as Obj;
  delete out.remove;
  delete out.add;
  for (const k of keys) delete out[k];
  return out;
}

const ADD_HINT = '; to add it, set add: true';
/** An `add: true` entry can clash with the base or with an entry this same patch added first. */
const ALREADY = 'the base or an earlier entry in this patch already has';

/** Whether an edge endpoint `address` is node `id`, or a node inside it (`@id/...`). */
export const touchesEdgeEndpoint = (address: string, id: string) => address === id || address.startsWith(`@${id}/`);

/**
 * The edge of `edges` a patch entry without `add` applies to, or -1. An entry
 * with ports or jobs matches the edge with exactly its ends (a port or job it
 * leaves out means none), else the first edge with the ports and jobs it gives.
 * An entry with neither prefers a portless, jobless edge, else the only edge
 * between its nodes; `ambiguous` counts the candidates when there are several
 * and none is plain.
 */
export function matchEdgeEntry(
  entry: Pick<Edge, 'from' | 'to'>,
  edges: readonly Pick<Edge, 'from' | 'to'>[],
): { index: number; ambiguous: number } {
  const sameEnds = (b: Pick<Edge, 'from' | 'to'>) => b.from.node === entry.from.node && b.to.node === entry.to.node;
  const plain = (e: Pick<Edge, 'from' | 'to'>) =>
    e.from.port === undefined && e.to.port === undefined && e.from.job === undefined && e.to.job === undefined;
  if (plain(entry)) {
    const candidates = edges.flatMap((b, i) => (sameEnds(b) ? [i] : []));
    const portless = candidates.filter((i) => plain(edges[i]));
    if (portless.length > 0) return { index: portless[0], ambiguous: 0 };
    if (candidates.length === 1) return { index: candidates[0], ambiguous: 0 };
    return { index: -1, ambiguous: candidates.length };
  }
  const exact = edges.findIndex(
    (b) =>
      sameEnds(b) &&
      b.from.port === entry.from.port &&
      b.to.port === entry.to.port &&
      b.from.job === entry.from.job &&
      b.to.job === entry.to.job,
  );
  if (exact !== -1) return { index: exact, ambiguous: 0 };
  const index = edges.findIndex(
    (b) =>
      sameEnds(b) &&
      (entry.from.port === undefined || entry.from.port === b.from.port) &&
      (entry.to.port === undefined || entry.to.port === b.to.port) &&
      (entry.from.job === undefined || entry.from.job === b.from.job) &&
      (entry.to.job === undefined || entry.to.job === b.to.job),
  );
  return { index, ambiguous: 0 };
}

/**
 * Why `entry` would turn the base node into another kind of node, or undefined.
 * A ref node stays a subsystem and an inline node stays inline: replacing a ref
 * node is not allowed, and a `ref` the base node never had would name a file
 * nothing loads.
 */
function changedKind(base: Obj, entry: Obj): string | undefined {
  if (typeof own(base, 'ref') === 'string') {
    if (own(entry, 'type') !== undefined && own(entry, 'type') !== null) {
      return 'sets type, but the base node is a ref node; a patch cannot turn a subsystem into an inline node';
    }
    if (Object.hasOwn(entry, 'ref') && typeof own(entry, 'ref') !== 'string') {
      return 'removes ref from a base ref node; a patch cannot turn a subsystem into an inline node';
    }
    return undefined;
  }
  if (own(entry, 'ref') !== undefined && own(entry, 'ref') !== null) {
    return 'sets ref, but the base node is an inline node; a patch cannot turn an inline node into a subsystem';
  }
  return undefined;
}

export function applyPatch(
  base: Canvas,
  patch: PatchCanvas,
  baseProv: CanvasProvenance,
  ctx: { project: string; file: string },
): PatchResult {
  const prov = cloneProvenance(baseProv);
  const issues: LoadIssue[] = [];
  const patchRefs = new Map<string, string>();
  const addedRefs = new Map<string, string>();
  const issue = (code: LoadIssue['code'], message: string) =>
    issues.push({ code, severity: 'error', file: ctx.file, message });
  /** True when the entry says both `add` and `remove`: it is reported and not applied. */
  const addAndRemove = (what: string, entry: Obj): boolean => {
    if (own(entry, 'add') !== true || own(entry, 'remove') !== true) return false;
    issue('file-invalid', `Patch entry for ${what} sets both add and remove; the entry is ignored`);
    return true;
  };
  const mark = (origin: Origin, extra: Partial<Touch> = {}): Touch => ({ origin, project: ctx.project, ...extra });

  let nodes: Node[] = (base.nodes ?? []).map((n) => ({ ...n }) as Node);
  let edges: Edge[] = (base.edges ?? []).map((e) => ({ ...e }));
  const entities: Entity[] = (base.entities ?? []).map((e) => ({ ...e }));
  const removedIds = new Set<string>();
  const readdedIds = new Set<string>();

  /** `kept` comes from `expandAppends`: the fields the entry appended to. */
  const recordPathFields = (id: string, entry: Obj, kept: Map<string, number>) => {
    const owners = prov.pathFields.get(id) ?? new Map<string, PathOwner>();
    for (const f of PATH_FIELDS) setOwner(owners, f, own(entry, f), kept.get(f), ctx.project);
    if (owners.size > 0) prov.pathFields.set(id, owners);
    else prov.pathFields.delete(id);
  };

  // --- nodes ---
  for (const entry of patch.nodes ?? []) {
    const e = entry as Obj & { id: string };
    const remove = own(e, 'remove') === true;
    const add = own(e, 'add') === true;
    const type = own(e, 'type');
    const ref = own(e, 'ref');
    const idx = nodes.findIndex((n) => n.id === e.id);

    if (addAndRemove(`node '${e.id}'`, e)) continue;

    if (idx !== -1) {
      if (add) {
        issue('patch-target-exists', `Patch entry for node '${e.id}' sets add: true, but ${ALREADY} that node; the entry is not applied`);
        continue;
      }
      const current = nodes[idx] as Obj;
      if (remove) {
        nodes.splice(idx, 1);
        removedIds.add(e.id);
        prov.nodes.delete(e.id);
        prov.pathFields.delete(e.id);
        continue;
      }
      const kindChange = changedKind(current, e);
      if (kindChange) {
        issue('file-invalid', `Patch entry for node '${e.id}' ${kindChange}; the entry is ignored`);
        continue;
      }
      const isRefPatch = typeof own(current, 'ref') === 'string' && typeof ref === 'string';
      if (isRefPatch) patchRefs.set(e.id, ref as string);
      const { entry: rest, kept } = expandAppends(current, without(e, ...(isRefPatch ? ['ref'] : [])), APPEND_FIELDS.node);
      const refOnly = isRefPatch && Object.keys(rest).every((k) => k === 'id');
      const replaced = typeof type === 'string' && type !== own(current, 'type');
      nodes[idx] = mergePatch(current, rest) as Node;
      if (!refOnly) {
        prov.nodes.set(
          e.id,
          replaced ? mark('replaced', { previousType: own(current, 'type') as string }) : mark('enriched'),
        );
        recordPathFields(e.id, rest, kept);
      }
      continue;
    }

    if (!add) {
      issue(
        'patch-target-missing',
        remove
          ? `Patch entry for node '${e.id}' matches no base node`
          : `Patch entry for node '${e.id}' matches no base node${ADD_HINT}`,
      );
      continue;
    }
    if (typeof type !== 'string' && typeof ref !== 'string') {
      issue('file-invalid', `Patch entry for node '${e.id}' sets add: true but has no type or ref; the entry is ignored`);
      continue;
    }
    const { entry: fields, kept } = expandAppends({}, without(e), APPEND_FIELDS.node);
    const added = mergePatch({}, fields) as Node;
    nodes.push(added);
    readdedIds.add(e.id);
    prov.nodes.set(e.id, mark('added'));
    recordPathFields(e.id, added as Obj, kept);
    if (typeof ref === 'string' && type === undefined) addedRefs.set(e.id, ref);
  }

  // --- cascade of removed nodes ---
  if (removedIds.size > 0) {
    const touching = (e: Edge) =>
      [...removedIds].some((id) => touchesEdgeEndpoint(e.from.node, id) || touchesEdgeEndpoint(e.to.node, id));
    for (const e of edges.filter(touching)) {
      prov.edges.delete(edgeKey(e));
      prov.edgePathFields.delete(edgeKey(e));
    }
    edges = edges.filter((e) => !touching(e));
  }

  // --- edges ---
  for (const entry of patch.edges ?? []) {
    const label = `${entry.from.node} -> ${entry.to.node}`;
    if (addAndRemove(`edge ${label}`, entry)) continue;
    if (own(entry, 'add') === true) {
      const key = edgeKey(entry as Edge);
      if (edges.some((b) => edgeKey(b) === key)) {
        issue('patch-edge-exists', `Patch entry for edge ${label} sets add: true, but ${ALREADY} that edge; the entry is not applied`);
        continue;
      }
      const { entry: fields, kept } = expandAppends({}, without(entry), APPEND_FIELDS.edge);
      const added = mergePatch({}, fields) as Edge;
      edges.push(added);
      prov.edges.set(key, mark('added'));
      setOwner(prov.edgePathFields, key, added.enforcedBy, kept.get('enforcedBy'), ctx.project);
      continue;
    }
    const { index: match, ambiguous } = matchEdgeEntry(entry, edges);
    if (match !== -1) {
      const key = edgeKey(edges[match]);
      if (own(entry, 'remove') === true) {
        edges.splice(match, 1);
        prov.edges.delete(key);
        prov.edgePathFields.delete(key);
        continue;
      }
      const { entry: rest, kept } = expandAppends(edges[match] as Obj, without(entry), APPEND_FIELDS.edge);
      edges[match] = mergePatch(edges[match], rest) as Edge;
      prov.edges.set(key, mark('enriched'));
      setOwner(prov.edgePathFields, key, own(rest, 'enforcedBy'), kept.get('enforcedBy'), ctx.project);
      continue;
    }
    if (ambiguous > 1) {
      issue(
        'patch-edge-missing',
        `Edge patch ${label} is ambiguous: ${ambiguous} edges between these nodes; specify ports`,
      );
      continue;
    }
    issue(
      'patch-edge-missing',
      own(entry, 'remove') === true
        ? `Patch entry for edge ${label} matches no base edge`
        : `Patch entry for edge ${label} matches no base edge${ADD_HINT}`,
    );
  }

  // --- entities ---
  for (const entry of patch.entities ?? []) {
    if (addAndRemove(`entity '${entry.name}'`, entry)) continue;
    const add = own(entry, 'add') === true;
    const idx = entities.findIndex((x) => x.name === entry.name);
    if (idx !== -1) {
      if (add) {
        issue('patch-target-exists', `Patch entry for entity '${entry.name}' sets add: true, but ${ALREADY} that entity; the entry is not applied`);
      } else if (own(entry, 'remove') === true) {
        entities.splice(idx, 1);
        prov.entities.delete(entry.name);
        prov.entityPathFields.delete(entry.name);
      } else {
        const { entry: rest, kept } = expandAppends(entities[idx] as Obj, without(entry), APPEND_FIELDS.entity);
        entities[idx] = mergePatch(entities[idx], rest) as Entity;
        prov.entities.set(entry.name, mark('enriched'));
        setOwner(prov.entityPathFields, entry.name, own(rest, 'codeRefs'), kept.get('codeRefs'), ctx.project);
      }
    } else if (add) {
      const { entry: fields, kept } = expandAppends({}, without(entry), APPEND_FIELDS.entity);
      const added = mergePatch({}, fields) as Entity;
      entities.push(added);
      prov.entities.set(entry.name, mark('added'));
      setOwner(prov.entityPathFields, entry.name, added.codeRefs, kept.get('codeRefs'), ctx.project);
    } else {
      issue(
        'patch-target-missing',
        own(entry, 'remove') === true
          ? `Patch entry for entity '${entry.name}' matches no base entity`
          : `Patch entry for entity '${entry.name}' matches no base entity${ADD_HINT}`,
      );
    }
  }

  // Removed nodes leave no dangling zone membership or trust. Appends are already plain lists here.
  // An id the patch removes and adds back is still there.
  const gone = new Set([...removedIds].filter((id) => !readdedIds.has(id)));
  if (gone.size > 0) {
    const scrub = (list: string[] | undefined) =>
      Array.isArray(list) && list.some((c) => gone.has(c)) ? list.filter((c) => !gone.has(c)) : list;
    nodes = nodes.map((n) => {
      const { contains, acceptsFrom } = n as { contains?: string[]; acceptsFrom?: string[] };
      const c = scrub(contains);
      const a = scrub(acceptsFrom);
      return c === contains && a === acceptsFrom
        ? n
        : ({ ...n, ...(c !== contains && { contains: c }), ...(a !== acceptsFrom && { acceptsFrom: a }) } as Node);
    });
  }

  // --- root fields ---
  const STRUCTURAL = ['nodes', 'edges', 'entities', 'extends'];
  const baseRoot = without(base, ...STRUCTURAL);
  const { entry: patchRoot, kept } = expandAppends(baseRoot, without(patch, ...STRUCTURAL), APPEND_FIELDS.canvas);
  const canvas = mergePatch(baseRoot, patchRoot) as Canvas;
  setOwner(prov.rootPathFields, 'codeRefs', own(patchRoot, 'codeRefs'), kept.get('codeRefs'), ctx.project);
  if (base.nodes !== undefined || nodes.length > 0) canvas.nodes = nodes;
  if (base.edges !== undefined || edges.length > 0) canvas.edges = edges;
  if (base.entities !== undefined || entities.length > 0) canvas.entities = entities;

  return { canvas, provenance: prov, issues, patchRefs, addedRefs };
}
