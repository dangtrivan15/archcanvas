import type { Canvas, Edge, Entity, Node, PatchCanvas } from '../types';
import { edgeKeyOf } from '../types/edgeKey';
import type { LoadIssue } from './fileResolver';

export type Origin = 'base' | 'added' | 'replaced' | 'enriched';

/** `project` is the last project that touched the item. */
export interface Touch {
  origin: Origin;
  project: string;
  /** The base node's type, set when origin is 'replaced'. */
  previousType?: string;
}

export interface CanvasProvenance {
  nodes: Map<string, Touch>;
  /** Keyed by edgeKeyOf(from.node, from.port, to.node, to.port). */
  edges: Map<string, Touch>;
  entities: Map<string, Touch>;
  /** Per node id: 'codeRefs' | 'decision' | 'enforcedBy' -> project that last set it. */
  pathFields: Map<string, Map<string, string>>;
  /** Edge key -> project that last set enforcedBy. */
  edgePathFields: Map<string, string>;
  /** Canvas-level path fields ('codeRefs') -> project that last set them. */
  rootPathFields: Map<string, string>;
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

/** RFC 7386 JSON Merge Patch. Pure: neither input is mutated. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isObj(patch)) return patch;
  const out: Obj = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

export const PATH_FIELDS = ['codeRefs', 'decision', 'enforcedBy'] as const;

const edgeKey = (e: Edge) => edgeKeyOf(e.from.node, e.from.port, e.to.node, e.to.port);

export function baseProvenance(canvas: Canvas, project: string): CanvasProvenance {
  const touch = (): Touch => ({ origin: 'base', project });
  return {
    nodes: new Map((canvas.nodes ?? []).map((n) => [n.id, touch()])),
    edges: new Map((canvas.edges ?? []).map((e) => [edgeKey(e), touch()])),
    entities: new Map((canvas.entities ?? []).map((e) => [e.name, touch()])),
    pathFields: new Map(),
    edgePathFields: new Map(),
    rootPathFields: new Map(canvas.codeRefs != null ? [['codeRefs', project]] : []),
  };
}

function cloneProvenance(p: CanvasProvenance): CanvasProvenance {
  return {
    nodes: new Map(p.nodes),
    edges: new Map(p.edges),
    entities: new Map(p.entities),
    pathFields: new Map([...p.pathFields].map(([k, v]) => [k, new Map(v)])),
    edgePathFields: new Map(p.edgePathFields),
    rootPathFields: new Map(p.rootPathFields),
  };
}

/** Drops the patch-only `remove` key (and optionally others) from an entry. */
function without<T extends object>(entry: T, ...keys: string[]): Obj {
  const out = { ...entry } as Obj;
  delete out.remove;
  for (const k of keys) delete out[k];
  return out;
}

const touchesEdgeEndpoint = (address: string, id: string) => address === id || address.startsWith(`@${id}/`);

/**
 * Why `entry` would turn the base node into another kind of node, or undefined.
 * A ref node stays a subsystem and an inline node stays inline: replacing a ref
 * node is not allowed, and a `ref` the base node never had would name a file
 * nothing loads.
 */
function changedKind(base: Obj, entry: Obj): string | undefined {
  if (typeof base.ref === 'string') {
    if (entry.type !== undefined && entry.type !== null) {
      return 'sets type, but the base node is a ref node; a patch cannot turn a subsystem into an inline node';
    }
    if ('ref' in entry && typeof entry.ref !== 'string') {
      return 'removes ref from a base ref node; a patch cannot turn a subsystem into an inline node';
    }
    return undefined;
  }
  if (entry.ref !== undefined && entry.ref !== null) {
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
  const mark = (origin: Origin, extra: Partial<Touch> = {}): Touch => ({ origin, project: ctx.project, ...extra });

  let nodes: Node[] = (base.nodes ?? []).map((n) => ({ ...n }) as Node);
  let edges: Edge[] = (base.edges ?? []).map((e) => ({ ...e }));
  const entities: Entity[] = (base.entities ?? []).map((e) => ({ ...e }));
  const removedIds = new Set<string>();

  const recordPathFields = (id: string, entry: Obj) => {
    for (const f of PATH_FIELDS) {
      if (entry[f] === undefined || entry[f] === null) continue;
      const m = prov.pathFields.get(id) ?? new Map<string, string>();
      m.set(f, ctx.project);
      prov.pathFields.set(id, m);
    }
  };

  // --- nodes ---
  for (const entry of patch.nodes ?? []) {
    const e = entry as Obj & { id: string; type?: string; ref?: string; remove?: boolean };
    const idx = nodes.findIndex((n) => n.id === e.id);

    if (idx !== -1) {
      const current = nodes[idx] as Obj;
      if (e.remove === true) {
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
      const isRefPatch = typeof current.ref === 'string' && typeof e.ref === 'string';
      if (isRefPatch) patchRefs.set(e.id, e.ref as string);
      const rest = without(e, ...(isRefPatch ? ['ref'] : []));
      const refOnly = isRefPatch && Object.keys(rest).every((k) => k === 'id');
      const replaced = typeof e.type === 'string' && e.type !== current.type;
      nodes[idx] = mergePatch(current, rest) as Node;
      if (!refOnly) {
        prov.nodes.set(
          e.id,
          replaced ? mark('replaced', { previousType: current.type as string }) : mark('enriched'),
        );
        recordPathFields(e.id, rest);
      }
      continue;
    }

    if (e.remove === true || (e.type === undefined && e.ref === undefined)) {
      issue('patch-target-missing', `Patch entry for node '${e.id}' matches no base node and has no type or ref`);
      continue;
    }
    const added = mergePatch({}, without(e)) as Node;
    nodes.push(added);
    prov.nodes.set(e.id, mark('added'));
    recordPathFields(e.id, added as Obj);
    if (typeof e.ref === 'string' && e.type === undefined) addedRefs.set(e.id, e.ref);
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
    const sameEnds = (b: Edge) => b.from.node === entry.from.node && b.to.node === entry.to.node;
    let match: number;
    let ambiguous = 0;
    if (entry.from.port === undefined && entry.to.port === undefined) {
      const candidates = edges.flatMap((b, i) => (sameEnds(b) ? [i] : []));
      const portless = candidates.filter((i) => edges[i].from.port === undefined && edges[i].to.port === undefined);
      if (portless.length > 0) match = portless[0];
      else if (candidates.length === 1) match = candidates[0];
      else {
        match = -1;
        ambiguous = candidates.length;
      }
    } else {
      match = edges.findIndex(
        (b) =>
          sameEnds(b) &&
          (entry.from.port === undefined || entry.from.port === b.from.port) &&
          (entry.to.port === undefined || entry.to.port === b.to.port),
      );
    }
    const label = `${entry.from.node} -> ${entry.to.node}`;
    if (match !== -1) {
      const key = edgeKey(edges[match]);
      if (entry.remove === true) {
        edges.splice(match, 1);
        prov.edges.delete(key);
        prov.edgePathFields.delete(key);
        continue;
      }
      const rest = without(entry);
      edges[match] = mergePatch(edges[match], rest) as Edge;
      prov.edges.set(key, mark('enriched'));
      if (rest.enforcedBy !== undefined && rest.enforcedBy !== null) prov.edgePathFields.set(key, ctx.project);
      continue;
    }
    if (ambiguous > 1) {
      issue(
        'patch-edge-missing',
        `Edge patch ${label} is ambiguous: ${ambiguous} edges between these nodes; specify ports`,
      );
      continue;
    }
    if (entry.remove === true || entry.protocol === undefined) {
      issue('patch-edge-missing', `Patch entry for edge ${label} matches no base edge and has no protocol`);
      continue;
    }
    const added = mergePatch({}, without(entry)) as Edge;
    edges.push(added);
    prov.edges.set(edgeKey(added), mark('added'));
    if (added.enforcedBy !== undefined) prov.edgePathFields.set(edgeKey(added), ctx.project);
  }

  // --- entities ---
  for (const entry of patch.entities ?? []) {
    const idx = entities.findIndex((x) => x.name === entry.name);
    if (idx !== -1) {
      if (entry.remove === true) {
        entities.splice(idx, 1);
        prov.entities.delete(entry.name);
      } else {
        entities[idx] = mergePatch(entities[idx], without(entry)) as Entity;
        prov.entities.set(entry.name, mark('enriched'));
      }
    } else if (entry.remove === true) {
      issue('patch-target-missing', `Patch entry for entity '${entry.name}' matches no base entity`);
    } else {
      entities.push(mergePatch({}, without(entry)) as Entity);
      prov.entities.set(entry.name, mark('added'));
    }
  }

  // Removed nodes leave no dangling zone membership.
  if (removedIds.size > 0) {
    nodes = nodes.map((n) => {
      const contains = (n as { contains?: string[] }).contains;
      return Array.isArray(contains) && contains.some((c) => removedIds.has(c))
        ? ({ ...n, contains: contains.filter((c) => !removedIds.has(c)) } as Node)
        : n;
    });
  }

  // --- root fields ---
  const STRUCTURAL = ['nodes', 'edges', 'entities', 'extends'];
  const baseRoot = without(base, ...STRUCTURAL);
  const patchRoot = without(patch, ...STRUCTURAL);
  const canvas = mergePatch(baseRoot, patchRoot) as Canvas;
  if ('codeRefs' in patchRoot) {
    if (patchRoot.codeRefs === null) prov.rootPathFields.delete('codeRefs');
    else if (patchRoot.codeRefs !== undefined) prov.rootPathFields.set('codeRefs', ctx.project);
  }
  if (base.nodes !== undefined || nodes.length > 0) canvas.nodes = nodes;
  if (base.edges !== undefined || edges.length > 0) canvas.edges = edges;
  if (base.entities !== undefined || entities.length > 0) canvas.entities = entities;

  return { canvas, provenance: prov, issues, patchRefs, addedRefs };
}
