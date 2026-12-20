import { describe, it, expect, beforeEach, vi } from 'vitest';
import { enablePatches } from 'immer';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useGraphStore } from '@/store/graphStore';
import { useCanvasStore } from '@/store/canvasStore';
import { usePlacementStore } from '@/store/placementStore';
import { useHistoryStore } from '@/store/historyStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { edgeKeyOf } from '@/types/edgeKey';
import { memorySource } from '@/platform/projectSource';

enablePatches();

const seedNodes = [
  { id: 'node-a', type: 'compute/service', displayName: 'Node A' },
  { id: 'node-b', type: 'compute/service', displayName: 'Node B' },
];
const seedEdges = [{ from: { node: 'node-a' }, to: { node: 'node-b' } }];

function makeMainYaml() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas({
    apiVersion: 'archcanvas/v1',
    project: { name: 'CanvasStoreTest' },
    nodes: seedNodes,
    edges: seedEdges,
  } as any);
}

async function setupStores() {
  useFileStore.setState({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
  });

  useCanvasStore.setState({
    selectedNodeIds: new Set(),
    selectedEdgeKeys: new Set(),
    draftEdge: null,
  });

  const fs = new InMemoryFileSystem();
  fs.seed({ 'archcanvas/main.yaml': makeMainYaml() });

  await useFileStore.getState().openProject(memorySource(fs));
  await useRegistryStore.getState().initialize();

  return fs;
}

describe('canvasStore', () => {
  beforeEach(async () => {
    await setupStores();
  });

  // --- selectNodes ---

  it('selectNodes sets selectedNodeIds and clears selectedEdgeKeys', () => {
    // First seed some edge selection
    useCanvasStore.setState({ selectedEdgeKeys: new Set(['node-a→node-b']) });

    useCanvasStore.getState().selectNodes(['node-a', 'node-b']);

    const { selectedNodeIds, selectedEdgeKeys } = useCanvasStore.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-a', 'node-b']));
    expect(selectedEdgeKeys.size).toBe(0);
  });

  it('selectNodes replaces prior node selection', () => {
    useCanvasStore.getState().selectNodes(['node-a']);
    useCanvasStore.getState().selectNodes(['node-b']);

    const { selectedNodeIds } = useCanvasStore.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-b']));
    expect(selectedNodeIds.has('node-a')).toBe(false);
  });

  // --- selectEdge ---

  it('selectEdge sets selectedEdgeKeys and clears selectedNodeIds', () => {
    useCanvasStore.setState({ selectedNodeIds: new Set(['node-a']) });

    useCanvasStore.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });

    const { selectedEdgeKeys, selectedNodeIds } = useCanvasStore.getState();
    expect(selectedEdgeKeys).toEqual(new Set(['node-a→node-b']));
    expect(selectedNodeIds.size).toBe(0);
  });

  // --- clearSelection ---

  it('clearSelection empties both sets', () => {
    useCanvasStore.setState({
      selectedNodeIds: new Set(['node-a']),
      selectedEdgeKeys: new Set(['node-a→node-b']),
    });

    useCanvasStore.getState().clearSelection();

    const { selectedNodeIds, selectedEdgeKeys } = useCanvasStore.getState();
    expect(selectedNodeIds.size).toBe(0);
    expect(selectedEdgeKeys.size).toBe(0);
  });

  // --- startDraftEdge ---

  it('startDraftEdge sets draftEdge', () => {
    useCanvasStore.getState().startDraftEdge({ node: 'node-a', port: 'out' });

    const { draftEdge } = useCanvasStore.getState();
    expect(draftEdge).toEqual({ from: { node: 'node-a', port: 'out' } });
  });

  // --- completeDraftEdge ---

  it('completeDraftEdge calls graphStore.addEdge and clears draftEdge on success', () => {
    // Add a third node so the edge doesn't already exist
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'node-c', type: 'compute/service' });

    useCanvasStore.getState().startDraftEdge({ node: 'node-a' });
    const result = useCanvasStore.getState().completeDraftEdge(ROOT_CANVAS_KEY,{ node: 'node-c' });

    expect(result.ok).toBe(true);

    const { draftEdge } = useCanvasStore.getState();
    expect(draftEdge).toBeNull();

    // Verify the edge was actually added
    const canvas = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edge = (canvas.data.edges ?? []).find(
      (e) => e.from.node === 'node-a' && e.to.node === 'node-c',
    );
    expect(edge).toBeDefined();
  });

  it('completeDraftEdge clears draftEdge even on failure', () => {
    // node-a → node-b already exists in seed data — this will produce DUPLICATE_EDGE
    useCanvasStore.getState().startDraftEdge({ node: 'node-a' });
    const result = useCanvasStore.getState().completeDraftEdge(ROOT_CANVAS_KEY,{ node: 'node-b' });

    expect(result.ok).toBe(false);

    const { draftEdge } = useCanvasStore.getState();
    expect(draftEdge).toBeNull();
  });

  it('completeDraftEdge refuses a drawn edge between nodes already joined in that direction by a ported edge', () => {
    const p1 = { from: { node: 'node-a', port: 'p1' }, to: { node: 'node-b' } };
    const data = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    useFileStore.getState().updateCanvasData(ROOT_CANVAS_KEY, { ...data, edges: [p1] });
    useCanvasStore.getState().startDraftEdge({ node: 'node-a' });
    const result = useCanvasStore.getState().completeDraftEdge(ROOT_CANVAS_KEY, { node: 'node-b' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('DUPLICATE_EDGE');
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges).toEqual([p1]);
  });

  // --- cancelDraftEdge ---

  it('cancelDraftEdge clears draftEdge', () => {
    useCanvasStore.getState().startDraftEdge({ node: 'node-a' });
    useCanvasStore.getState().cancelDraftEdge();

    expect(useCanvasStore.getState().draftEdge).toBeNull();
  });

  // --- deleteSelection ---

  it('deleteSelection removes selected nodes via graphStore', () => {
    useCanvasStore.getState().selectNodes(['node-a']);
    const result = useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);

    expect(result).toBeNull(); // null = all succeeded

    const canvas = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');
  });

  it('deleteSelection removes selected edges via graphStore', () => {
    useCanvasStore.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });
    const result = useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);

    expect(result).toBeNull();

    const canvas = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edges = canvas.data.edges ?? [];
    const still = edges.find((e) => e.from.node === 'node-a' && e.to.node === 'node-b');
    expect(still).toBeUndefined();
  });

  it('deleteSelection with one of two edges that differ by port removes only that edge', () => {
    const p1 = { from: { node: 'node-a', port: 'p1' }, to: { node: 'node-b' } };
    const p2 = { from: { node: 'node-a', port: 'p2' }, to: { node: 'node-b' } };
    const data = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    useFileStore.getState().updateCanvasData(ROOT_CANVAS_KEY, { ...data, edges: [p1, p2] });
    useCanvasStore.setState({ selectedEdgeKeys: new Set([edgeKeyOf('node-a', 'p2', 'node-b', undefined)]) });

    expect(useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY)).toBeNull();
    expect(useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges).toEqual([p1]);
  });

  it('deleteSelection clears selection after operation', () => {
    useCanvasStore.getState().selectNodes(['node-a']);
    useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);

    const { selectedNodeIds, selectedEdgeKeys } = useCanvasStore.getState();
    expect(selectedNodeIds.size).toBe(0);
    expect(selectedEdgeKeys.size).toBe(0);
  });

  it('deleteSelection returns null when nothing selected', () => {
    const result = useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);
    expect(result).toBeNull();
  });

  it('deleteSelection returns first failure result when a node does not exist', () => {
    useCanvasStore.setState({ selectedNodeIds: new Set(['ghost-node']), selectedEdgeKeys: new Set() });
    const result = useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);

    expect(result).not.toBeNull();
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.error.code).toBe('NODE_NOT_FOUND');
    }
  });

  it('deleteSelection of multiple nodes produces a single undo entry', () => {
    useHistoryStore.getState().clear();

    // Select both seed nodes and delete
    useCanvasStore.getState().selectNodes(['node-a', 'node-b']);
    useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);

    // Should be exactly 1 history entry, not 2
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);

    // Both nodes should be gone
    const canvas = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');
    expect(ids).not.toContain('node-b');
  });

  it('single undo after multi-node delete restores all nodes', () => {
    useHistoryStore.getState().clear();

    useCanvasStore.getState().selectNodes(['node-a', 'node-b']);
    useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);

    // One undo should restore both nodes
    useHistoryStore.getState().undo();

    const canvas = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).toContain('node-a');
    expect(ids).toContain('node-b');
  });

  it('redo after batch-undo re-deletes all nodes', () => {
    useHistoryStore.getState().clear();

    useCanvasStore.getState().selectNodes(['node-a', 'node-b']);
    useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY);
    useHistoryStore.getState().undo();
    useHistoryStore.getState().redo();

    const canvas = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');
    expect(ids).not.toContain('node-b');
  });

  // --- mutual exclusivity ---

  it('selectNodes clears selectedEdgeKeys (mutual exclusivity)', () => {
    useCanvasStore.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });
    expect(useCanvasStore.getState().selectedEdgeKeys.size).toBe(1);

    useCanvasStore.getState().selectNodes(['node-a']);
    expect(useCanvasStore.getState().selectedEdgeKeys.size).toBe(0);
    expect(useCanvasStore.getState().selectedNodeIds.size).toBe(1);
  });

  it('selectEdge clears selectedNodeIds (mutual exclusivity)', () => {
    useCanvasStore.getState().selectNodes(['node-a', 'node-b']);
    expect(useCanvasStore.getState().selectedNodeIds.size).toBe(2);

    useCanvasStore.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });
    expect(useCanvasStore.getState().selectedNodeIds.size).toBe(0);
    expect(useCanvasStore.getState().selectedEdgeKeys.size).toBe(1);
  });

  // --- multi-select via setState (toggle-additive from useCanvasInteractions) ---

  it('supports multi-node selection via selectNodes with multiple ids', () => {
    useCanvasStore.getState().selectNodes(['node-a', 'node-b']);
    const { selectedNodeIds } = useCanvasStore.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-a', 'node-b']));
  });

  it('supports multi-edge selection via direct setState', () => {
    useCanvasStore.setState({
      selectedEdgeKeys: new Set(['node-a→node-b', 'node-b→node-a']),
      selectedNodeIds: new Set(),
    });
    const { selectedEdgeKeys } = useCanvasStore.getState();
    expect(selectedEdgeKeys.size).toBe(2);
    expect(selectedEdgeKeys.has('node-a→node-b')).toBe(true);
    expect(selectedEdgeKeys.has('node-b→node-a')).toBe(true);
  });

  // --- highlightEdges ---

  describe('highlightEdges', () => {
    it('sets highlightedEdgeIds', () => {
      useCanvasStore.getState().highlightEdges(['e1', 'e2']);
      expect(useCanvasStore.getState().highlightedEdgeIds).toEqual(['e1', 'e2']);
    });

    it('clearHighlight resets to empty', () => {
      useCanvasStore.getState().highlightEdges(['e1']);
      useCanvasStore.getState().clearHighlight();
      expect(useCanvasStore.getState().highlightedEdgeIds).toEqual([]);
    });
  });
  it('a throw inside a batched operation still closes the batch', () => {
    useCanvasStore.getState().selectNodes(['node-a']);
    const removeNode = vi.spyOn(useGraphStore.getState(), 'removeNode').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => useCanvasStore.getState().deleteSelection(ROOT_CANVAS_KEY)).toThrow('boom');
    removeNode.mockRestore();

    const before = useHistoryStore.getState().undoStack.length;
    useHistoryStore.getState().beginBatch();
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'x1', type: 'compute/service' });
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'x2', type: 'compute/service' });
    useHistoryStore.getState().commitBatch();

    expect(useHistoryStore.getState().undoStack.length).toBe(before + 1);
  });
});

describe('copies of auto-placed nodes', () => {
  const id = ROOT_CANVAS_KEY;
  const nodesNow = () => useFileStore.getState().getCanvas(id)!.data.nodes!;

  beforeEach(async () => {
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    useHistoryStore.getState().clear();
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': serializeCanvas({
        apiVersion: 'archcanvas/v1',
        project: { name: 'Copies' },
        nodes: [
          { id: 'a', type: 'compute/service' },
          { id: 'b', type: 'compute/service' },
        ],
      } as any),
    });
    await useFileStore.getState().openProject(memorySource(fs));
    await useRegistryStore.getState().initialize();
    usePlacementStore.setState({
      results: new Map(),
      displayed: new Map([[id, new Map([['a', { x: 10, y: 20 }], ['b', { x: 30, y: 40 }]])]]),
    });
    useCanvasStore.getState().selectNodes(['a']);
  });

  function expectPinnedCopy() {
    const nodes = nodesNow();
    expect(nodes).toHaveLength(3);
    expect(nodes.find((n) => n.id === 'a')!.position).toEqual({ x: 10, y: 20 });
    expect(nodes.find((n) => n.id === 'b')!.position).toEqual({ x: 30, y: 40 });
    const copy = nodes.find((n) => n.id !== 'a' && n.id !== 'b')!;
    expect(copy.position).toMatchObject({ x: 40, y: 50 });
  }

  it('duplicate gives the copy the source position plus the offset, pins the rest, one undo step', async () => {
    const before = useHistoryStore.getState().undoStack.length;
    await useCanvasStore.getState().duplicateSelection(id);
    expectPinnedCopy();
    expect(useHistoryStore.getState().undoStack.length).toBe(before + 1);
    useHistoryStore.getState().undo();
    expect(nodesNow()).toHaveLength(2);
    expect(nodesNow().every((n) => n.position === undefined)).toBe(true);
  });

  it('copy then paste behaves the same', async () => {
    const before = useHistoryStore.getState().undoStack.length;
    useCanvasStore.getState().copySelection(id);
    await useCanvasStore.getState().pasteFromClipboard(id);
    expectPinnedCopy();
    expect(useHistoryStore.getState().undoStack.length).toBe(before + 1);
  });
});
