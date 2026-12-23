import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { createTestSession } from '../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

const ROOT = ROOT_CANVAS_KEY;

/** Set up a minimal project with nodes and edges for clipboard testing */
function setupProject(
  nodes: Array<{ id: string; type?: string; displayName?: string; position?: { x: number; y: number } }>,
  edges: Array<{ from: { node: string; port?: string }; to: { node: string; port?: string }; label?: string }> = [],
) {
  session.file.getState().initializeEmptyProject();

  const gs = session.graph.getState();
  for (const n of nodes) {
    gs.addNode(ROOT, {
      id: n.id,
      type: n.type ?? 'compute/service',
      displayName: n.displayName,
      position: n.position,
    });
  }
  for (const e of edges) {
    gs.addEdge(ROOT, { from: e.from, to: e.to, label: e.label });
  }

  // Clear history so tests start clean
  session.history.getState().clear();
}

function getCanvasNodes() {
  const canvas = session.file.getState().getCanvas(ROOT);
  return canvas?.data.nodes ?? [];
}

function getCanvasEdges() {
  const canvas = session.file.getState().getCanvas(ROOT);
  return canvas?.data.edges ?? [];
}

beforeEach(() => {
  // Reset all stores
  session.canvas.setState({
    selectedNodeIds: new Set(),
    selectedEdgeKeys: new Set(),
    draftEdge: null,
    highlightedEdgeIds: [],
  });
  session.clipboard.getState().clear();
  session.history.getState().clear();
});

// =====================================================================
// copySelection
// =====================================================================

describe('copySelection', () => {
  it('copies selected nodes to clipboard', () => {
    setupProject([
      { id: 'n1', displayName: 'A' },
      { id: 'n2', displayName: 'B' },
    ]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().copySelection(ROOT);

    const payload = session.clipboard.getState().payload;
    expect(payload).not.toBeNull();
    expect(payload!.nodes).toHaveLength(1);
    expect(payload!.nodes[0].id).toBe('n1');
    expect(payload!.sourceCanvasId).toBe(ROOT);
  });

  it('does nothing with empty selection', () => {
    setupProject([{ id: 'n1' }]);
    session.canvas.getState().copySelection(ROOT);

    expect(session.clipboard.getState().payload).toBeNull();
  });

  it('includes internal edges in clipboard', () => {
    setupProject(
      [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }],
      [
        { from: { node: 'n1' }, to: { node: 'n2' } },
        { from: { node: 'n2' }, to: { node: 'n3' } },
      ],
    );

    session.canvas.getState().selectNodes(['n1', 'n2']);
    session.canvas.getState().copySelection(ROOT);

    const payload = session.clipboard.getState().payload;
    expect(payload!.edges).toHaveLength(1);
    expect(payload!.edges[0].from.node).toBe('n1');
    expect(payload!.edges[0].to.node).toBe('n2');
  });

  it('does not modify the canvas', () => {
    setupProject([{ id: 'n1' }, { id: 'n2' }]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().copySelection(ROOT);

    expect(getCanvasNodes()).toHaveLength(2);
  });
});

// =====================================================================
// cutSelection
// =====================================================================

describe('cutSelection', () => {
  it('copies to clipboard and removes from canvas', () => {
    setupProject([
      { id: 'n1', displayName: 'A' },
      { id: 'n2', displayName: 'B' },
    ]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().cutSelection(ROOT);

    // Clipboard has the cut node
    const payload = session.clipboard.getState().payload;
    expect(payload).not.toBeNull();
    expect(payload!.nodes).toHaveLength(1);
    expect(payload!.nodes[0].id).toBe('n1');

    // Canvas only has n2 remaining
    expect(getCanvasNodes()).toHaveLength(1);
    expect(getCanvasNodes()[0].id).toBe('n2');
  });

  it('clears selection after cut', () => {
    setupProject([{ id: 'n1' }]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().cutSelection(ROOT);

    expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
  });
});

// =====================================================================
// pasteFromClipboard
// =====================================================================

describe('pasteFromClipboard', () => {
  it('returns null when clipboard is empty', async () => {
    setupProject([{ id: 'n1' }]);
    const result = await session.canvas.getState().pasteFromClipboard(ROOT);
    expect(result).toBeNull();
  });

  it('adds new nodes with fresh IDs', async () => {
    setupProject([{ id: 'n1', displayName: 'A', position: { x: 100, y: 200 } }]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().copySelection(ROOT);
    await session.canvas.getState().pasteFromClipboard(ROOT);

    const nodes = getCanvasNodes();
    expect(nodes).toHaveLength(2);

    const newNode = nodes.find((n) => n.id !== 'n1')!;
    expect(newNode).toBeDefined();
    expect(newNode.id).toMatch(/^node-/);
    expect(newNode.id).not.toBe('n1');
  });

  it('offsets pasted positions', async () => {
    setupProject([{ id: 'n1', position: { x: 100, y: 200 } }]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().copySelection(ROOT);
    await session.canvas.getState().pasteFromClipboard(ROOT);

    const nodes = getCanvasNodes();
    const newNode = nodes.find((n) => n.id !== 'n1')!;
    expect(newNode.position).toEqual({ x: 130, y: 230 });
  });

  it('selects the pasted nodes', async () => {
    setupProject([{ id: 'n1' }, { id: 'n2' }]);

    session.canvas.getState().selectNodes(['n1', 'n2']);
    session.canvas.getState().copySelection(ROOT);
    await session.canvas.getState().pasteFromClipboard(ROOT);

    const selected = session.canvas.getState().selectedNodeIds;
    expect(selected.size).toBe(2);

    // Selected IDs should be new (not n1, n2)
    expect(selected.has('n1')).toBe(false);
    expect(selected.has('n2')).toBe(false);
  });

  it('recreates internal edges with remapped IDs', async () => {
    setupProject(
      [{ id: 'n1' }, { id: 'n2' }],
      [{ from: { node: 'n1' }, to: { node: 'n2' } }],
    );

    session.canvas.getState().selectNodes(['n1', 'n2']);
    session.canvas.getState().copySelection(ROOT);
    await session.canvas.getState().pasteFromClipboard(ROOT);

    const edges = getCanvasEdges();
    expect(edges).toHaveLength(2); // original + pasted

    // The new edge should reference the new node IDs
    const newNodes = getCanvasNodes().filter((n) => n.id !== 'n1' && n.id !== 'n2');
    const newEdge = edges.find(
      (e) => e.from.node !== 'n1' && e.to.node !== 'n2',
    );
    expect(newEdge).toBeDefined();
    expect(newNodes.some((n) => n.id === newEdge!.from.node)).toBe(true);
    expect(newNodes.some((n) => n.id === newEdge!.to.node)).toBe(true);
  });

  it('paste is undoable as a single step', async () => {
    setupProject([{ id: 'n1' }]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().copySelection(ROOT);
    await session.canvas.getState().pasteFromClipboard(ROOT);

    expect(getCanvasNodes()).toHaveLength(2);

    session.history.getState().undo();
    expect(getCanvasNodes()).toHaveLength(1);
    expect(getCanvasNodes()[0].id).toBe('n1');
  });

  it('can paste multiple times', async () => {
    setupProject([{ id: 'n1' }]);

    session.canvas.getState().selectNodes(['n1']);
    session.canvas.getState().copySelection(ROOT);

    await session.canvas.getState().pasteFromClipboard(ROOT);
    await session.canvas.getState().pasteFromClipboard(ROOT);

    expect(getCanvasNodes()).toHaveLength(3);
    // All IDs should be unique
    const ids = getCanvasNodes().map((n) => n.id);
    expect(new Set(ids).size).toBe(3);
  });
});

// =====================================================================
// duplicateSelection
// =====================================================================

describe('duplicateSelection', () => {
  it('returns null with empty selection', async () => {
    setupProject([{ id: 'n1' }]);
    const result = await session.canvas.getState().duplicateSelection(ROOT);
    expect(result).toBeNull();
  });

  it('creates a copy with new IDs', async () => {
    setupProject([
      { id: 'n1', displayName: 'A', position: { x: 100, y: 200 } },
    ]);

    session.canvas.getState().selectNodes(['n1']);
    await session.canvas.getState().duplicateSelection(ROOT);

    const nodes = getCanvasNodes();
    expect(nodes).toHaveLength(2);

    const newNode = nodes.find((n) => n.id !== 'n1')!;
    expect(newNode.id).toMatch(/^node-/);
    expect(newNode.position).toEqual({ x: 130, y: 230 });
  });

  it('selects the duplicated nodes', async () => {
    setupProject([{ id: 'n1' }]);

    session.canvas.getState().selectNodes(['n1']);
    await session.canvas.getState().duplicateSelection(ROOT);

    const selected = session.canvas.getState().selectedNodeIds;
    expect(selected.size).toBe(1);
    expect(selected.has('n1')).toBe(false);
  });

  it('does not use the clipboard', async () => {
    setupProject([{ id: 'n1' }]);

    session.canvas.getState().selectNodes(['n1']);
    await session.canvas.getState().duplicateSelection(ROOT);

    // Clipboard should remain empty
    expect(session.clipboard.getState().payload).toBeNull();
  });

  it('duplicates nodes with internal edges', async () => {
    setupProject(
      [{ id: 'n1' }, { id: 'n2' }],
      [{ from: { node: 'n1' }, to: { node: 'n2' } }],
    );

    session.canvas.getState().selectNodes(['n1', 'n2']);
    await session.canvas.getState().duplicateSelection(ROOT);

    expect(getCanvasNodes()).toHaveLength(4);
    expect(getCanvasEdges()).toHaveLength(2);
  });

  it('is undoable as a single step', async () => {
    setupProject([{ id: 'n1' }, { id: 'n2' }]);

    session.canvas.getState().selectNodes(['n1', 'n2']);
    await session.canvas.getState().duplicateSelection(ROOT);

    expect(getCanvasNodes()).toHaveLength(4);

    session.history.getState().undo();
    expect(getCanvasNodes()).toHaveLength(2);
  });
});
