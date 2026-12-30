import { describe, it, expect, beforeEach, vi } from 'vitest';
import { enablePatches } from 'immer';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { edgeKeyOf } from '@/types/edgeKey';
import { memorySource } from '@/platform/projectSource';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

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
  session.file.setState({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
  });

  session.canvas.setState({
    selectedNodeIds: new Set(),
    selectedEdgeKeys: new Set(),
    draftEdge: null,
  });

  const fs = new InMemoryFileSystem();
  fs.seed({ 'archcanvas/main.yaml': makeMainYaml() });

  await session.file.getState().openProject(memorySource(fs));
  await session.types.getState().initialize();

  return fs;
}

describe('canvasStore', () => {
  beforeEach(async () => {
    await setupStores();
  });

  // --- selectNodes ---

  it('selectNodes sets selectedNodeIds and clears selectedEdgeKeys', () => {
    // First seed some edge selection
    session.canvas.setState({ selectedEdgeKeys: new Set(['node-a→node-b']) });

    session.canvas.getState().selectNodes(['node-a', 'node-b']);

    const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-a', 'node-b']));
    expect(selectedEdgeKeys.size).toBe(0);
  });

  it('selectNodes replaces prior node selection', () => {
    session.canvas.getState().selectNodes(['node-a']);
    session.canvas.getState().selectNodes(['node-b']);

    const { selectedNodeIds } = session.canvas.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-b']));
    expect(selectedNodeIds.has('node-a')).toBe(false);
  });

  // --- selectEdge ---

  it('selectEdge sets selectedEdgeKeys and clears selectedNodeIds', () => {
    session.canvas.setState({ selectedNodeIds: new Set(['node-a']) });

    session.canvas.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });

    const { selectedEdgeKeys, selectedNodeIds } = session.canvas.getState();
    expect(selectedEdgeKeys).toEqual(new Set(['node-a→node-b']));
    expect(selectedNodeIds.size).toBe(0);
  });

  // --- clearSelection ---

  it('clearSelection empties both sets', () => {
    session.canvas.setState({
      selectedNodeIds: new Set(['node-a']),
      selectedEdgeKeys: new Set(['node-a→node-b']),
    });

    session.canvas.getState().clearSelection();

    const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
    expect(selectedNodeIds.size).toBe(0);
    expect(selectedEdgeKeys.size).toBe(0);
  });

  // --- deselectNodes ---

  it('deselectNodes takes only the given nodes off the selection', () => {
    const edges = new Set(['node-a→node-b']);
    session.canvas.setState({ selectedNodeIds: new Set(['node-a', 'node-b']), selectedEdgeKeys: edges });

    session.canvas.getState().deselectNodes(['node-a', 'gone']);

    const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-b']));
    expect(selectedEdgeKeys).toBe(edges);
  });

  it('deselectNodes leaves the selection as it is when none of the nodes is selected', () => {
    const selected = new Set(['node-b']);
    session.canvas.setState({ selectedNodeIds: selected });

    session.canvas.getState().deselectNodes(['node-a']);

    expect(session.canvas.getState().selectedNodeIds).toBe(selected);
  });

  // --- startDraftEdge ---

  it('startDraftEdge sets draftEdge', () => {
    session.canvas.getState().startDraftEdge({ node: 'node-a', port: 'out' });

    const { draftEdge } = session.canvas.getState();
    expect(draftEdge).toEqual({ from: { node: 'node-a', port: 'out' } });
  });

  // --- completeDraftEdge ---

  it('completeDraftEdge calls graphStore.addEdge and clears draftEdge on success', () => {
    // Add a third node so the edge doesn't already exist
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'node-c', type: 'compute/service' });

    session.canvas.getState().startDraftEdge({ node: 'node-a' });
    const result = session.canvas.getState().completeDraftEdge(ROOT_CANVAS_KEY,{ node: 'node-c' });

    expect(result.ok).toBe(true);

    const { draftEdge } = session.canvas.getState();
    expect(draftEdge).toBeNull();

    // Verify the edge was actually added
    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edge = (canvas.data.edges ?? []).find(
      (e) => e.from.node === 'node-a' && e.to.node === 'node-c',
    );
    expect(edge).toBeDefined();
  });

  it('completeDraftEdge clears draftEdge even on failure', () => {
    // node-a → node-b already exists in seed data — this will produce DUPLICATE_EDGE
    session.canvas.getState().startDraftEdge({ node: 'node-a' });
    const result = session.canvas.getState().completeDraftEdge(ROOT_CANVAS_KEY,{ node: 'node-b' });

    expect(result.ok).toBe(false);

    const { draftEdge } = session.canvas.getState();
    expect(draftEdge).toBeNull();
  });

  it('completeDraftEdge refuses a drawn edge between nodes already joined in that direction by a ported edge', () => {
    const p1 = { from: { node: 'node-a', port: 'p1' }, to: { node: 'node-b' } };
    const data = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, { ...data, edges: [p1] });
    session.canvas.getState().startDraftEdge({ node: 'node-a' });
    const result = session.canvas.getState().completeDraftEdge(ROOT_CANVAS_KEY, { node: 'node-b' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('DUPLICATE_EDGE');
    expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges).toEqual([p1]);
  });

  it('completeDraftEdge allows a second arrow from svc to pg on another job', () => {
    const { completeDraftEdge } = session.canvas.getState();
    expect(completeDraftEdge(ROOT_CANVAS_KEY, { node: 'node-b', job: 'a' }, { node: 'node-a' }).ok).toBe(true);
    expect(completeDraftEdge(ROOT_CANVAS_KEY, { node: 'node-b', job: 'b' }, { node: 'node-a' }).ok).toBe(true);
    const edges = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges;
    expect(edges).toHaveLength(3);
  });

  it('completeDraftEdge refuses the same job twice with DUPLICATE_EDGE', () => {
    const { completeDraftEdge } = session.canvas.getState();
    expect(completeDraftEdge(ROOT_CANVAS_KEY, { node: 'node-b', job: 'a' }, { node: 'node-a' }).ok).toBe(true);
    const again = completeDraftEdge(ROOT_CANVAS_KEY, { node: 'node-b', job: 'a' }, { node: 'node-a' });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe('DUPLICATE_EDGE');
  });

  // --- cancelDraftEdge ---

  it('cancelDraftEdge clears draftEdge', () => {
    session.canvas.getState().startDraftEdge({ node: 'node-a' });
    session.canvas.getState().cancelDraftEdge();

    expect(session.canvas.getState().draftEdge).toBeNull();
  });

  // --- deleteSelection ---

  it('deleteSelection removes selected nodes via graphStore', () => {
    session.canvas.getState().selectNodes(['node-a']);
    const result = session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);

    expect(result).toBeNull(); // null = all succeeded

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');
  });

  it('deleteSelection removes selected edges via graphStore', () => {
    session.canvas.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });
    const result = session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);

    expect(result).toBeNull();

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const edges = canvas.data.edges ?? [];
    const still = edges.find((e) => e.from.node === 'node-a' && e.to.node === 'node-b');
    expect(still).toBeUndefined();
  });

  it('deleteSelection with one of two edges that differ by port removes only that edge', () => {
    const p1 = { from: { node: 'node-a', port: 'p1' }, to: { node: 'node-b' } };
    const p2 = { from: { node: 'node-a', port: 'p2' }, to: { node: 'node-b' } };
    const data = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, { ...data, edges: [p1, p2] });
    session.canvas.setState({ selectedEdgeKeys: new Set([edgeKeyOf({ node: 'node-a', port: 'p2' }, { node: 'node-b' })]) });

    expect(session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY)).toBeNull();
    expect(session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges).toEqual([p1]);
  });

  it('deleteSelection clears selection after operation', () => {
    session.canvas.getState().selectNodes(['node-a']);
    session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);

    const { selectedNodeIds, selectedEdgeKeys } = session.canvas.getState();
    expect(selectedNodeIds.size).toBe(0);
    expect(selectedEdgeKeys.size).toBe(0);
  });

  it('deleteSelection returns null when nothing selected', () => {
    const result = session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);
    expect(result).toBeNull();
  });

  it('deleteSelection returns first failure result when a node does not exist', () => {
    session.canvas.setState({ selectedNodeIds: new Set(['ghost-node']), selectedEdgeKeys: new Set() });
    const result = session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);

    expect(result).not.toBeNull();
    expect(result?.ok).toBe(false);
    if (result && !result.ok) {
      expect(result.error.code).toBe('NODE_NOT_FOUND');
    }
  });

  it('deleteSelection of multiple nodes produces a single undo entry', () => {
    session.history.getState().clear();

    // Select both seed nodes and delete
    session.canvas.getState().selectNodes(['node-a', 'node-b']);
    session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);

    // Should be exactly 1 history entry, not 2
    expect(session.history.getState().undoStack).toHaveLength(1);

    // Both nodes should be gone
    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');
    expect(ids).not.toContain('node-b');
  });

  it('single undo after multi-node delete restores all nodes', () => {
    session.history.getState().clear();

    session.canvas.getState().selectNodes(['node-a', 'node-b']);
    session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);

    // One undo should restore both nodes
    session.history.getState().undo();

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).toContain('node-a');
    expect(ids).toContain('node-b');
  });

  it('redo after batch-undo re-deletes all nodes', () => {
    session.history.getState().clear();

    session.canvas.getState().selectNodes(['node-a', 'node-b']);
    session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY);
    session.history.getState().undo();
    session.history.getState().redo();

    const canvas = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const ids = (canvas.data.nodes ?? []).map((n) => n.id);
    expect(ids).not.toContain('node-a');
    expect(ids).not.toContain('node-b');
  });

  // --- mutual exclusivity ---

  it('selectNodes clears selectedEdgeKeys (mutual exclusivity)', () => {
    session.canvas.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });
    expect(session.canvas.getState().selectedEdgeKeys.size).toBe(1);

    session.canvas.getState().selectNodes(['node-a']);
    expect(session.canvas.getState().selectedEdgeKeys.size).toBe(0);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(1);
  });

  it('selectEdge clears selectedNodeIds (mutual exclusivity)', () => {
    session.canvas.getState().selectNodes(['node-a', 'node-b']);
    expect(session.canvas.getState().selectedNodeIds.size).toBe(2);

    session.canvas.getState().selectEdge({ from: { node: 'node-a' }, to: { node: 'node-b' } });
    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
    expect(session.canvas.getState().selectedEdgeKeys.size).toBe(1);
  });

  // --- multi-select via setState (toggle-additive from useCanvasInteractions) ---

  it('supports multi-node selection via selectNodes with multiple ids', () => {
    session.canvas.getState().selectNodes(['node-a', 'node-b']);
    const { selectedNodeIds } = session.canvas.getState();
    expect(selectedNodeIds).toEqual(new Set(['node-a', 'node-b']));
  });

  it('supports multi-edge selection via direct setState', () => {
    session.canvas.setState({
      selectedEdgeKeys: new Set(['node-a→node-b', 'node-b→node-a']),
      selectedNodeIds: new Set(),
    });
    const { selectedEdgeKeys } = session.canvas.getState();
    expect(selectedEdgeKeys.size).toBe(2);
    expect(selectedEdgeKeys.has('node-a→node-b')).toBe(true);
    expect(selectedEdgeKeys.has('node-b→node-a')).toBe(true);
  });

  // --- highlightEdges ---

  describe('highlightEdges', () => {
    it('sets highlightedEdgeIds', () => {
      session.canvas.getState().highlightEdges(['e1', 'e2']);
      expect(session.canvas.getState().highlightedEdgeIds).toEqual(['e1', 'e2']);
    });

    it('clearHighlight resets to empty', () => {
      session.canvas.getState().highlightEdges(['e1']);
      session.canvas.getState().clearHighlight();
      expect(session.canvas.getState().highlightedEdgeIds).toEqual([]);
    });
  });

  // --- jobDrag ---

  describe('jobDrag', () => {
    it('follows the pointer from its start until it ends', () => {
      const canvas = () => session.canvas.getState();
      expect(canvas().jobDrag).toBeNull();
      canvas().startJobDrag({ nodeId: 'node-a', job: 'cache', x: 10, y: 20 });
      expect(canvas().jobDrag).toEqual({ nodeId: 'node-a', job: 'cache', x: 10, y: 20 });
      canvas().moveJobDrag(30, 40);
      expect(canvas().jobDrag).toEqual({ nodeId: 'node-a', job: 'cache', x: 30, y: 40 });
      canvas().endJobDrag();
      expect(canvas().jobDrag).toBeNull();
    });

    it('a move with no drag going starts none', () => {
      session.canvas.getState().moveJobDrag(30, 40);
      expect(session.canvas.getState().jobDrag).toBeNull();
    });
  });

  it('a throw inside a batched operation still closes the batch', () => {
    session.canvas.getState().selectNodes(['node-a']);
    const removeNode = vi.spyOn(session.graph.getState(), 'removeNode').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => session.canvas.getState().deleteSelection(ROOT_CANVAS_KEY)).toThrow('boom');
    removeNode.mockRestore();

    const before = session.history.getState().undoStack.length;
    session.history.getState().beginBatch();
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'x1', type: 'compute/service' });
    session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'x2', type: 'compute/service' });
    session.history.getState().commitBatch();

    expect(session.history.getState().undoStack.length).toBe(before + 1);
  });
});

describe('copies of auto-placed nodes', () => {
  const id = ROOT_CANVAS_KEY;
  const nodesNow = () => session.file.getState().getCanvas(id)!.data.nodes!;

  beforeEach(async () => {
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    session.history.getState().clear();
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
    await session.file.getState().openProject(memorySource(fs));
    await session.types.getState().initialize();
    session.placement.setState({
      results: new Map(),
      displayed: new Map([[id, new Map([['a', { x: 10, y: 20 }], ['b', { x: 30, y: 40 }]])]]),
    });
    session.canvas.getState().selectNodes(['a']);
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
    const before = session.history.getState().undoStack.length;
    await session.canvas.getState().duplicateSelection(id);
    expectPinnedCopy();
    expect(session.history.getState().undoStack.length).toBe(before + 1);
    session.history.getState().undo();
    expect(nodesNow()).toHaveLength(2);
    expect(nodesNow().every((n) => n.position === undefined)).toBe(true);
  });

  it('copy then paste behaves the same', async () => {
    const before = session.history.getState().undoStack.length;
    session.canvas.getState().copySelection(id);
    await session.canvas.getState().pasteFromClipboard(id);
    expectPinnedCopy();
    expect(session.history.getState().undoStack.length).toBe(before + 1);
  });
});
