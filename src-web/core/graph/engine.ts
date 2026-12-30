import { produceWithPatches } from 'immer';
import type {
  Appendable,
  Canvas,
  InlineNode,
  Edge,
  Entity,
  Note,
  Position,
  Node,
  NodeJob,
} from '@/types';
import { hasNodeType, listEntries } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import type { NodeDefRegistry } from '@/core/registry/core';
import type { EngineResult, EngineWarning } from './types';
import { validateNode, validateEdge } from './validation';
import { reachedDef } from './jobs';
import { arePortsCompatible } from '../protocol/compatibility';

// --- Node Operations ---

export function addNode(
  canvas: Canvas,
  node: Node,
  registry?: NodeDefRegistry,
): EngineResult {
  const nodes = canvas.nodes ?? [];

  if (nodes.some((n) => n.id === node.id)) {
    return { ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: node.id } };
  }

  const warnings: EngineWarning[] = [];
  if (!('ref' in node) && registry) {
    warnings.push(...validateNode(node, registry));
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    (draft.nodes ??= []).push(node);
  });

  return { ok: true, data, patches, inversePatches, warnings };
}

type ZoneListField = 'contains' | 'acceptsFrom';

/**
 * Drops `id` from the `field` list of every node in `nodes` that lists it, in either
 * shape (a plain list, or `{ append }`). A plain list stays, empty. An `{ append }`
 * list that empties loses its key, so the base's list applies, unless `keepEmpty`
 * says the node has no list underneath: then it becomes `[]` (a zone stays a zone,
 * and an empty `acceptsFrom` stays closed). With `keepAppend`, an emptied `{ append }`
 * stays `{ append: [] }`: it leaves a base list as it is and resolves to `[]` where the
 * base has none, so the writer need not know the base. Returns the ids of the nodes whose key was deleted.
 */
function dropFromList(
  nodes: readonly object[],
  id: string,
  field: ZoneListField,
  keepEmpty?: (nodeId: string, field: ZoneListField) => boolean,
  keepAppend?: boolean,
): string[] {
  const emptied: string[] = [];
  for (const n of nodes as { id: string; contains?: Appendable<string>; acceptsFrom?: Appendable<string> }[]) {
    const c = n[field];
    if (!c || !listEntries(c).includes(id)) continue;
    if (Array.isArray(c)) {
      n[field] = c.filter((m) => m !== id);
    } else {
      const left = c.append.filter((m) => m !== id);
      if (left.length || keepAppend) n[field] = { append: left };
      else if (keepEmpty?.(n.id, field)) n[field] = [];
      else {
        delete n[field];
        emptied.push(n.id);
      }
    }
  }
  return emptied;
}

/** Drops `id` from every zone's `contains` and `acceptsFrom`; returns the ids of nodes that lost a key. */
export function dropFromZoneLists(
  nodes: readonly object[],
  id: string,
  keepEmpty?: (nodeId: string, field: ZoneListField) => boolean,
  keepAppend?: boolean,
): string[] {
  return [
    ...new Set([
      ...dropFromList(nodes, id, 'contains', keepEmpty, keepAppend),
      ...dropFromList(nodes, id, 'acceptsFrom', keepEmpty, keepAppend),
    ]),
  ];
}

/**
 * Takes node `nodeId` out of `draft` and out of every zone's lists, leaving its
 * edges alone. With `patchFile`, see `removeNode`.
 */
export function dropNodeEntry(draft: Canvas, nodeId: string, patchFile?: boolean): void {
  // An entry without `add: true` patches a base node: dropping it would bring that node back when the base loads.
  const removeMark = patchFile && (draft.nodes ?? []).some((n) => n.id === nodeId && (n as { add?: boolean }).add !== true);
  draft.nodes = removeMark
    ? (draft.nodes ?? []).map((n) => (n.id === nodeId ? ({ id: nodeId, remove: true } as unknown as typeof n) : n))
    : (draft.nodes ?? []).filter((n) => n.id !== nodeId);
  dropFromZoneLists(draft.nodes, nodeId, undefined, patchFile);
}

/**
 * `patchFile` says `canvas` is an extending project's patch file edited without its
 * base: what the base lists or sets is unknown, so an emptied `{ append }` stays
 * `{ append: [] }`, and an entry that patches a base node becomes `{ id, remove: true }`. A plain canvas passes nothing.
 */
export function removeNode(
  canvas: Canvas,
  nodeId: string,
  opts: { patchFile?: boolean } = {},
): EngineResult {
  const nodes = canvas.nodes ?? [];

  if (!nodes.some((n) => n.id === nodeId)) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    dropNodeEntry(draft, nodeId, opts.patchFile);
    const touches = (e: Edge) =>
      e.from.node === nodeId || e.to.node === nodeId ||
      e.from.node.startsWith(`@${nodeId}/`) || e.to.node.startsWith(`@${nodeId}/`);
    if (opts.patchFile) {
      // Leave no `edges: []` in a file that had none.
      if ((draft.edges ?? []).some(touches)) draft.edges = draft.edges!.filter((e) => !touches(e));
    } else {
      draft.edges = (draft.edges ?? []).filter((e) => !touches(e));
    }
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

/** List fields may stay `{ append }` in an extending project's patch file (see `withEntries`). */
export type InlineNodeUpdates = Partial<
  Pick<InlineNode, 'displayName' | 'description' | 'args' | 'position' | 'color'>
> & {
  codeRefs?: Appendable<string>;
  notes?: Appendable<Note>;
  contains?: Appendable<string>;
  jobs?: Appendable<NodeJob>;
};

export function updateNode(
  canvas: Canvas,
  nodeId: string,
  updates: InlineNodeUpdates,
  registry?: NodeDefRegistry,
): EngineResult {
  const nodes = canvas.nodes ?? [];
  const node = nodes.find((n) => n.id === nodeId);

  if (!node) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
  }

  if ('ref' in node) {
    return { ok: false, error: { code: 'INVALID_REF_NODE_UPDATE' } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    const target = (draft.nodes ?? []).find((n) => n.id === nodeId)!;
    Object.assign(target, updates);
  });

  const warnings: EngineWarning[] = [];
  if (registry && 'args' in updates) {
    const updatedNode = (data.nodes ?? []).find((n) => n.id === nodeId)!;
    warnings.push(...validateNode(updatedNode, registry));
  }

  return { ok: true, data, patches, inversePatches, warnings };
}

export function updateNodePosition(
  canvas: Canvas,
  nodeId: string,
  position: Position,
): EngineResult {
  const nodes = canvas.nodes ?? [];

  if (!nodes.some((n) => n.id === nodeId)) {
    return { ok: false, error: { code: 'NODE_NOT_FOUND', nodeId } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    const target = (draft.nodes ?? []).find((n) => n.id === nodeId)!;
    // Merge so width/height and unknown position keys survive a move
    target.position = { ...target.position, ...position };
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

// --- Edge Operations ---

/**
 * An edge as the file format identifies it: its two ends, each a node and, when
 * it names one, a port. Two edges between the same nodes that differ by port are
 * two edges.
 */
export type EdgeRef = Pick<Edge, 'from' | 'to'>;

/** The key of the edge `ref` names: `edgeKeyOf` over its two ends. */
export const edgeRefKey = (ref: EdgeRef): string => edgeKeyOf(ref.from, ref.to);

const sameEdge = (ref: EdgeRef) => {
  const key = edgeRefKey(ref);
  return (e: EdgeRef) => edgeRefKey(e) === key;
};

export function addEdge(
  canvas: Canvas,
  edge: Edge,
  registry?: NodeDefRegistry,
): EngineResult {
  const nodes = canvas.nodes ?? [];
  const edges = canvas.edges ?? [];

  // Check endpoints exist (validate @ cross-scope refs against ref-nodes)
  for (const side of ['from', 'to'] as const) {
    const endpoint = edge[side];
    if (endpoint.node.startsWith('@')) {
      const slashIdx = endpoint.node.indexOf('/');
      if (slashIdx === -1) {
        return {
          ok: false,
          error: { code: 'INVALID_CROSS_SCOPE_REF', message: `Invalid cross-scope ref '${endpoint.node}' — missing /nodeId` },
        };
      }
      const refNodeId = endpoint.node.slice(1, slashIdx);
      const refNode = nodes.find((n) => n.id === refNodeId && 'ref' in n);
      if (!refNode) {
        return {
          ok: false,
          error: { code: 'CROSS_SCOPE_REF_NOT_FOUND', message: `Ref-node '${refNodeId}' not found in canvas` },
        };
      }
    } else {
      if (!nodes.some((n) => n.id === endpoint.node)) {
        return {
          ok: false,
          error: { code: 'EDGE_ENDPOINT_NOT_FOUND', endpoint: endpoint.node, side },
        };
      }
    }
  }

  // Protocol compatibility check (only when both ports specified and registry available)
  if (edge.from.port && edge.to.port && registry) {
    // Only check local nodes (cross-scope port resolution requires loading the remote canvas)
    if (!edge.from.node.startsWith('@') && !edge.to.node.startsWith('@')) {
      const fromNode = nodes.find((n) => n.id === edge.from.node);
      const toNode = nodes.find((n) => n.id === edge.to.node);

      if (fromNode && hasNodeType(fromNode) && toNode && hasNodeType(toNode)) {
        const fromDef = reachedDef(fromNode, edge.from, registry);
        const toDef = reachedDef(toNode, edge.to, registry);

        if (fromDef && toDef) {
          const fromPortDef = (fromDef.spec.ports ?? []).find(
            (p) => p.name === edge.from.port,
          );
          const toPortDef = (toDef.spec.ports ?? []).find(
            (p) => p.name === edge.to.port,
          );

          const compat = arePortsCompatible(fromPortDef, toPortDef);
          if (!compat.compatible) {
            return {
              ok: false,
              error: {
                code: 'PROTOCOL_MISMATCH',
                message: `Port '${compat.fromPortName}' [${compat.fromProtocols?.join(', ')}] → '${compat.toPortName}' [${compat.toProtocols?.join(', ')}] — no common protocol`,
              },
            };
          }
        }
      }
    }
  }

  // Self-loop check — raw string comparison is intentional. @ref/svc-a and svc-a
  // are different nodes in different scopes, so they are not a self-loop.
  if (edge.from.node === edge.to.node) {
    return { ok: false, error: { code: 'SELF_LOOP', nodeId: edge.from.node } };
  }

  // Duplicate check: the same ends, ports included
  if (edges.some(sameEdge(edge))) {
    return {
      ok: false,
      error: { code: 'DUPLICATE_EDGE', from: edge.from.node, to: edge.to.node },
    };
  }

  const warnings: EngineWarning[] = [];
  if (registry) {
    warnings.push(...validateEdge(edge, canvas, registry));
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    (draft.edges ??= []).push(edge);
  });

  return { ok: true, data, patches, inversePatches, warnings };
}

export function removeEdge(
  canvas: Canvas,
  ref: EdgeRef,
): EngineResult {
  const edges = canvas.edges ?? [];
  const isRef = sameEdge(ref);

  if (!edges.some(isRef)) {
    return { ok: false, error: { code: 'EDGE_NOT_FOUND', from: ref.from.node, to: ref.to.node } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    draft.edges = (draft.edges ?? []).filter((e) => !isRef(e));
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

export type EdgeUpdates = Partial<Pick<Edge, 'protocol' | 'label' | 'callback'>> & {
  entities?: Appendable<string>;
  notes?: Appendable<Note>;
};

export function updateEdge(
  canvas: Canvas,
  ref: EdgeRef,
  updates: EdgeUpdates,
): EngineResult {
  const edges = canvas.edges ?? [];
  const isRef = sameEdge(ref);

  if (!edges.some(isRef)) {
    return { ok: false, error: { code: 'EDGE_NOT_FOUND', from: ref.from.node, to: ref.to.node } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    const target = (draft.edges ?? []).find(isRef)!;
    Object.assign(target, updates);
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

// --- Entity Operations ---

export function addEntity(
  canvas: Canvas,
  entity: Entity,
): EngineResult {
  const entities = canvas.entities ?? [];

  if (entities.some((e) => e.name === entity.name)) {
    return { ok: false, error: { code: 'DUPLICATE_ENTITY', name: entity.name } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    (draft.entities ??= []).push(entity);
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

export function removeEntity(
  canvas: Canvas,
  entityName: string,
): EngineResult {
  const entities = canvas.entities ?? [];

  if (!entities.some((e) => e.name === entityName)) {
    return { ok: false, error: { code: 'ENTITY_NOT_FOUND', name: entityName } };
  }

  // Check if any edges reference this entity
  const edges = canvas.edges ?? [];
  const referencedBy = edges
    .filter((e) => listEntries(e.entities).includes(entityName))
    .map((e) => ({ from: e.from.node, to: e.to.node }));

  if (referencedBy.length > 0) {
    return {
      ok: false,
      error: { code: 'ENTITY_IN_USE', name: entityName, referencedBy },
    };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    draft.entities = (draft.entities ?? []).filter((e) => e.name !== entityName);
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}

export type EntityUpdates = Partial<Pick<Entity, 'description'>> & { codeRefs?: Appendable<string> };

export function updateEntity(
  canvas: Canvas,
  entityName: string,
  updates: EntityUpdates,
): EngineResult {
  const entities = canvas.entities ?? [];

  if (!entities.some((e) => e.name === entityName)) {
    return { ok: false, error: { code: 'ENTITY_NOT_FOUND', name: entityName } };
  }

  const [data, patches, inversePatches] = produceWithPatches(canvas, (draft) => {
    const target = (draft.entities ?? []).find((e) => e.name === entityName)!;
    Object.assign(target, updates);
  });

  return { ok: true, data, patches, inversePatches, warnings: [] };
}
