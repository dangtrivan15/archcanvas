import { create } from 'zustand';
import type { Node, Edge, Entity, Position } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import type { InlineNodeUpdates, EdgeUpdates, EntityUpdates } from '@/core/graph/engine';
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
import { isPatchCanvas, isBaseOwnedEntry } from '@/storage/patchCanvases';
import { useFileStore } from './fileStore';
import { useRegistryStore } from './registryStore';
import { useHistoryStore } from './historyStore';
import { useDiskSyncStore } from './diskSyncStore';
import { usePlacementStore } from './placementStore';
import { getCombined } from './combinedCanvas';
import { nodeOrigin } from '@/core/graph/combined';
import type { Canvas } from '@/types';

interface GraphStoreState {
  addNode(canvasId: string, node: Node): EngineResult;
  removeNode(canvasId: string, nodeId: string): EngineResult;
  updateNode(canvasId: string, nodeId: string, updates: InlineNodeUpdates): EngineResult;
  updateNodePosition(canvasId: string, nodeId: string, position: Position): EngineResult;
  addEdge(canvasId: string, edge: Edge): EngineResult;
  removeEdge(canvasId: string, from: string, to: string): EngineResult;
  updateEdge(canvasId: string, from: string, to: string, updates: EdgeUpdates): EngineResult;
  addEntity(canvasId: string, entity: Entity): EngineResult;
  removeEntity(canvasId: string, entityName: string): EngineResult;
  updateEntity(canvasId: string, entityName: string, updates: EntityUpdates): EngineResult;
  createSubsystem(
    parentCanvasId: string,
    input: { id: string; type: string; displayName?: string },
  ): EngineResult;
}

type ResolveResult =
  | { data: Canvas; error?: undefined }
  | { data?: undefined; error: EngineResult };

function resolveCanvas(canvasId: string): ResolveResult {
  const canvas = useFileStore.getState().getCanvas(canvasId);
  if (!canvas) {
    return { error: { ok: false, error: { code: 'CANVAS_NOT_FOUND', canvasId } } };
  }
  if (useDiskSyncStore.getState().readOnly.has(canvasId)) {
    return { error: { ok: false, error: { code: 'CANVAS_READ_ONLY', canvasId } } };
  }
  return { data: canvas.data };
}

// null → undefined: engine accepts NodeDefRegistry | undefined
function getRegistry() {
  return useRegistryStore.getState().registry ?? undefined;
}

/**
 * An entry the user creates, as `canvasId` must hold it. In an extending project's
 * patch file it is an addition: the app shows none of the base, so it says `add: true`
 * (a clash with a base id is then `patch-target-exists`). Anywhere else `add` means
 * nothing, so a copied one is dropped.
 */
function created<T extends { add?: boolean }>(canvasId: string, entry: T): T {
  const project = useFileStore.getState().project;
  if (project && isPatchCanvas(project, canvasId)) return { ...entry, add: true };
  if (!('add' in entry)) return entry;
  const { add: _add, ...rest } = entry;
  return rest as T;
}

function applyResult(canvasId: string, result: EngineResult): EngineResult {
  if (result.ok) {
    useFileStore.getState().updateCanvasData(canvasId, result.data);
    useHistoryStore.getState().pushPatches(canvasId, result.patches, result.inversePatches);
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
  canvasId: string,
  op: () => EngineResult,
  skipNodeId?: string,
): EngineResult {
  const resolved = resolveCanvas(canvasId);
  if (resolved.error) return resolved.error;

  const pins = usePlacementStore.getState().pinnable(canvasId, resolved.data);
  // In a patch file the base owns the position of an entry that enriches a base node.
  const project = useFileStore.getState().project;
  if (project) {
    const combined = getCombined(canvasId);
    for (const n of resolved.data.nodes ?? []) {
      if (pins.has(n.id) && isBaseOwnedEntry(project, canvasId, n, combined)) pins.delete(n.id);
    }
  }
  if (skipNodeId !== undefined) pins.delete(skipNodeId);
  if (pins.size === 0) return op();

  const hs = useHistoryStore.getState();
  hs.beginBatch();
  try {
    for (const [nodeId, position] of pins) {
      // Each write replaces the canvas data, so read it again.
      const current = useFileStore.getState().getCanvas(canvasId)?.data;
      if (!current) break;
      applyResult(canvasId, engineUpdateNodePosition(current, nodeId, position));
    }
    return op();
  } finally {
    hs.commitBatch();
  }
}

export const useGraphStore = create<GraphStoreState>(() => ({
  addNode(canvasId, node) {
    const add = () => {
      const resolved = resolveCanvas(canvasId);
      if (resolved.error) return resolved.error;
      return applyResult(canvasId, engineAddNode(resolved.data, created(canvasId, node), getRegistry()));
    };
    return node.position ? withPins(canvasId, add) : add();
  },

  removeNode(canvasId, nodeId) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineRemoveNode(resolved.data, nodeId));
  },

  updateNode(canvasId, nodeId, updates) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineUpdateNode(resolved.data, nodeId, updates, getRegistry()));
  },

  updateNodePosition(canvasId, nodeId, position) {
    // The base owns the layout of its own nodes: nothing is written, pins included.
    const combined = getCombined(canvasId);
    if (combined && combined.provenance.nodes.has(nodeId) && nodeOrigin(combined, nodeId) !== 'added') {
      return { ok: false, error: { code: 'BASE_NODE_POSITION', nodeId } };
    }
    return withPins(canvasId, () => {
      const resolved = resolveCanvas(canvasId);
      if (resolved.error) return resolved.error;
      return applyResult(canvasId, engineUpdateNodePosition(resolved.data, nodeId, position));
    }, nodeId);
  },

  addEdge(canvasId, edge) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineAddEdge(resolved.data, created(canvasId, edge), getRegistry()));
  },

  removeEdge(canvasId, from, to) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineRemoveEdge(resolved.data, from, to));
  },

  updateEdge(canvasId, from, to, updates) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineUpdateEdge(resolved.data, from, to, updates));
  },

  addEntity(canvasId, entity) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineAddEntity(resolved.data, created(canvasId, entity)));
  },

  removeEntity(canvasId, entityName) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineRemoveEntity(resolved.data, entityName));
  },

  updateEntity(canvasId, entityName, updates) {
    const resolved = resolveCanvas(canvasId);
    if (resolved.error) return resolved.error;
    return applyResult(canvasId, engineUpdateEntity(resolved.data, entityName, updates));
  },

  createSubsystem(parentCanvasId, input) {
    // 1. Resolve parent canvas
    const resolved = resolveCanvas(parentCanvasId);
    if (resolved.error) return resolved.error;

    // 2. Validate type against registry
    const registry = getRegistry();
    const nodeDef = registry?.resolve(input.type);
    if (!nodeDef) {
      return { ok: false, error: { code: 'UNKNOWN_SUBSYSTEM_TYPE' as const, type: input.type } };
    }
    const displayName = input.displayName ?? nodeDef.metadata.displayName;

    // 3. Register child canvas in fileStore (check canvas collision first)
    const childData = {
      id: input.id,
      type: input.type,
      displayName,
      nodes: [] as Node[],
      edges: [] as Edge[],
    };
    const regResult = useFileStore.getState().registerCanvas(
      input.id,
      `.archcanvas/${input.id}.yaml`,
      childData,
    );
    if (!regResult.ok) {
      return { ok: false, error: regResult.error };
    }

    // 5. Add RefNode to parent canvas
    const refNode = created(parentCanvasId, { id: input.id, ref: `${input.id}.yaml` } as Node);
    const engineResult = engineAddNode(resolved.data, refNode, getRegistry());

    // 6. Apply result (marks parent dirty + pushes undo patches)
    const applied = applyResult(parentCanvasId, engineResult);

    // 7. Mark child dirty (for persistence on save)
    if (applied.ok) {
      useFileStore.getState().markDirty(input.id);
    }

    return applied;
  },
}));

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__archcanvas_graphStore__ = useGraphStore;
}
