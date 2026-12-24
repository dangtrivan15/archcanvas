import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { createTestSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

enablePatches();

function makeMainYaml() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas({
    apiVersion: 'archcanvas/v1',
    project: { name: 'HistoryTest' },
    nodes: [{ id: 'node-a', type: 'compute/service', displayName: 'Node A' }],
  } as any);
}

async function setupStores() {
  session.file.setState({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
  });
  session.history.getState().clear();

  const fs = new InMemoryFileSystem();
  fs.seed({ 'archcanvas/main.yaml': makeMainYaml() });

  await session.file.getState().openProject(memorySource(fs));
  await session.types.getState().initialize();

  return fs;
}

describe('historyStore', () => {
  beforeEach(async () => {
    await setupStores();
  });

  describe('forgetCanvas', () => {
    it("drops only that canvas's entries and keeps undo working for the others", () => {
      const h = () => session.history.getState();
      session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'x1', type: 'compute/service' });
      h().pushPatches('other', [], []);
      session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'x2', type: 'compute/service' });
      h().forgetCanvas('other');
      expect(h().undoStack.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, ROOT_CANVAS_KEY]);
      h().undo();
      h().undo();
      const ids = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.map((n) => n.id);
      expect(ids).toEqual(['node-a']);
      expect(h().canUndo).toBe(false);
      expect(h().canRedo).toBe(true);
    });
  });

  describe('pushPatches', () => {
    it('adds an entry to undoStack', () => {
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      expect(session.history.getState().undoStack).toHaveLength(1);
    });

    it('sets canUndo to true after a push', () => {
      expect(session.history.getState().canUndo).toBe(false);
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      expect(session.history.getState().canUndo).toBe(true);
    });

    it('clears redoStack on new push', () => {
      // Seed a redo entry by doing undo
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'tmp',
        type: 'compute/service',
        displayName: 'Tmp',
        position: { x: 0, y: 0 },
      });
      session.history.getState().undo();
      expect(session.history.getState().redoStack).toHaveLength(1);

      // New push should clear redo
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      expect(session.history.getState().redoStack).toHaveLength(0);
      expect(session.history.getState().canRedo).toBe(false);
    });

    it('enforces max depth of 50, dropping the oldest', () => {
      for (let i = 0; i < 51; i++) {
        session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      }
      expect(session.history.getState().undoStack).toHaveLength(50);
    });
  });

  describe('canUndo / canRedo', () => {
    it('canUndo reflects undoStack length', () => {
      expect(session.history.getState().canUndo).toBe(false);
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      expect(session.history.getState().canUndo).toBe(true);
    });

    it('canRedo reflects redoStack length', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-b',
        type: 'compute/service',
        displayName: 'Node B',
        position: { x: 0, y: 0 },
      });
      expect(session.history.getState().canRedo).toBe(false);
      session.history.getState().undo();
      expect(session.history.getState().canRedo).toBe(true);
    });
  });

  describe('undo', () => {
    it('CRITICAL: actually mutates fileStore data, does not silently no-op', () => {
      // Add node via graphStore (pushes patches automatically)
      const result = session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-b',
        type: 'compute/service',
        displayName: 'Node B',
        position: { x: 10, y: 20 },
      });
      expect(result.ok).toBe(true);

      // Verify node exists in fileStore
      const canvasBefore = session.file.getState().getCanvas(ROOT_CANVAS_KEY);
      expect(canvasBefore?.data.nodes?.some((n) => n.id === 'node-b')).toBe(true);

      // Undo
      session.history.getState().undo();

      // CRITICAL: node must be gone from fileStore
      const canvasAfter = session.file.getState().getCanvas(ROOT_CANVAS_KEY);
      expect(canvasAfter?.data.nodes?.some((n) => n.id === 'node-b')).toBe(false);
    });

    it('pops from undoStack and pushes to redoStack', () => {
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      expect(session.history.getState().undoStack).toHaveLength(1);

      session.history.getState().undo();
      expect(session.history.getState().undoStack).toHaveLength(0);
      expect(session.history.getState().redoStack).toHaveLength(1);
    });

    it('is a no-op when undoStack is empty', () => {
      expect(session.history.getState().undoStack).toHaveLength(0);
      // Should not throw
      session.history.getState().undo();
      expect(session.history.getState().undoStack).toHaveLength(0);
      expect(session.history.getState().redoStack).toHaveLength(0);
    });

    it('updates canUndo and canRedo after undo', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-c',
        type: 'compute/service',
        displayName: 'Node C',
        position: { x: 0, y: 0 },
      });
      expect(session.history.getState().canUndo).toBe(true);
      expect(session.history.getState().canRedo).toBe(false);

      session.history.getState().undo();

      expect(session.history.getState().canUndo).toBe(false);
      expect(session.history.getState().canRedo).toBe(true);
    });
  });

  describe('redo', () => {
    it('pops from redoStack and pushes to undoStack', () => {
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      session.history.getState().undo();
      expect(session.history.getState().redoStack).toHaveLength(1);

      session.history.getState().redo();
      expect(session.history.getState().redoStack).toHaveLength(0);
      expect(session.history.getState().undoStack).toHaveLength(1);
    });

    it('is a no-op when redoStack is empty', () => {
      expect(session.history.getState().redoStack).toHaveLength(0);
      // Should not throw
      session.history.getState().redo();
      expect(session.history.getState().undoStack).toHaveLength(0);
    });

    it('redo after undo restores the added node', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-d',
        type: 'compute/service',
        displayName: 'Node D',
        position: { x: 5, y: 5 },
      });

      // Verify node is present
      expect(
        session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes?.some((n) => n.id === 'node-d')
      ).toBe(true);

      // Undo: node should disappear
      session.history.getState().undo();
      expect(
        session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes?.some((n) => n.id === 'node-d')
      ).toBe(false);

      // Redo: node should come back
      session.history.getState().redo();
      expect(
        session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes?.some((n) => n.id === 'node-d')
      ).toBe(true);
    });

    it('updates canUndo and canRedo after redo', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-e',
        type: 'compute/service',
        displayName: 'Node E',
        position: { x: 0, y: 0 },
      });
      session.history.getState().undo();
      expect(session.history.getState().canRedo).toBe(true);

      session.history.getState().redo();
      expect(session.history.getState().canRedo).toBe(false);
      expect(session.history.getState().canUndo).toBe(true);
    });
  });

  describe('multiple undo/redo cycles', () => {
    it('multiple undo/redo cycles work correctly', () => {
      // Add two nodes
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-x',
        type: 'compute/service',
        displayName: 'Node X',
        position: { x: 0, y: 0 },
      });
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'node-y',
        type: 'compute/service',
        displayName: 'Node Y',
        position: { x: 10, y: 10 },
      });

      const nodes = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes ?? [];

      expect(nodes().some((n) => n.id === 'node-x')).toBe(true);
      expect(nodes().some((n) => n.id === 'node-y')).toBe(true);

      // Undo node-y
      session.history.getState().undo();
      expect(nodes().some((n) => n.id === 'node-y')).toBe(false);
      expect(nodes().some((n) => n.id === 'node-x')).toBe(true);

      // Undo node-x
      session.history.getState().undo();
      expect(nodes().some((n) => n.id === 'node-x')).toBe(false);

      // Redo node-x
      session.history.getState().redo();
      expect(nodes().some((n) => n.id === 'node-x')).toBe(true);
      expect(nodes().some((n) => n.id === 'node-y')).toBe(false);

      // Redo node-y
      session.history.getState().redo();
      expect(nodes().some((n) => n.id === 'node-x')).toBe(true);
      expect(nodes().some((n) => n.id === 'node-y')).toBe(true);
    });
  });

  describe('batch operations', () => {
    it('beginBatch + commitBatch merges multiple pushes into one undo entry', () => {
      const hs = session.history.getState();
      hs.beginBatch();

      // Add two nodes — each goes through graphStore which calls pushPatches
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'batch-a',
        type: 'compute/service',
        displayName: 'Batch A',
        position: { x: 0, y: 0 },
      });
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'batch-b',
        type: 'compute/service',
        displayName: 'Batch B',
        position: { x: 10, y: 10 },
      });

      // During batch, nothing should be on the undo stack yet
      expect(session.history.getState().undoStack).toHaveLength(0);

      hs.commitBatch();

      // After commit, exactly one entry on the stack
      expect(session.history.getState().undoStack).toHaveLength(1);
    });

    it('single undo after batch reverses all batched operations', () => {
      const hs = session.history.getState();
      const nodes = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes ?? [];

      hs.beginBatch();

      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'batch-x',
        type: 'compute/service',
        displayName: 'Batch X',
        position: { x: 0, y: 0 },
      });
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'batch-y',
        type: 'compute/service',
        displayName: 'Batch Y',
        position: { x: 10, y: 10 },
      });

      hs.commitBatch();

      // Both nodes exist
      expect(nodes().some((n) => n.id === 'batch-x')).toBe(true);
      expect(nodes().some((n) => n.id === 'batch-y')).toBe(true);

      // Single undo removes both
      hs.undo();

      expect(nodes().some((n) => n.id === 'batch-x')).toBe(false);
      expect(nodes().some((n) => n.id === 'batch-y')).toBe(false);
    });

    it('redo after batch undo restores all batched operations', () => {
      const hs = session.history.getState();
      const nodes = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes ?? [];

      hs.beginBatch();

      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'redo-a',
        type: 'compute/service',
        displayName: 'Redo A',
        position: { x: 0, y: 0 },
      });
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'redo-b',
        type: 'compute/service',
        displayName: 'Redo B',
        position: { x: 10, y: 10 },
      });

      hs.commitBatch();
      hs.undo();

      // Both gone
      expect(nodes().some((n) => n.id === 'redo-a')).toBe(false);
      expect(nodes().some((n) => n.id === 'redo-b')).toBe(false);

      // Redo brings both back
      hs.redo();

      expect(nodes().some((n) => n.id === 'redo-a')).toBe(true);
      expect(nodes().some((n) => n.id === 'redo-b')).toBe(true);
    });

    it('commitBatch with empty buffer is a no-op', () => {
      const hs = session.history.getState();
      hs.beginBatch();
      hs.commitBatch();

      expect(session.history.getState().undoStack).toHaveLength(0);
      expect(session.history.getState().canUndo).toBe(false);
    });

    it('commitBatch with single entry does not require merging', () => {
      const hs = session.history.getState();
      hs.beginBatch();

      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'solo',
        type: 'compute/service',
        displayName: 'Solo',
        position: { x: 0, y: 0 },
      });

      hs.commitBatch();

      expect(session.history.getState().undoStack).toHaveLength(1);

      // Undo should work correctly
      hs.undo();
      const nodes = session.file.getState().getCanvas(ROOT_CANVAS_KEY)?.data.nodes ?? [];
      expect(nodes.some((n) => n.id === 'solo')).toBe(false);
    });
  });

  describe('clear', () => {
    it('empties both stacks and resets canUndo/canRedo', () => {
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      session.history.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
      // Trigger undo to populate redoStack
      session.history.getState().undo();

      expect(session.history.getState().undoStack.length).toBeGreaterThan(0);
      expect(session.history.getState().redoStack.length).toBeGreaterThan(0);

      session.history.getState().clear();

      expect(session.history.getState().undoStack).toHaveLength(0);
      expect(session.history.getState().redoStack).toHaveLength(0);
      expect(session.history.getState().canUndo).toBe(false);
      expect(session.history.getState().canRedo).toBe(false);
    });
  });

  describe('dirty flag tracking (save-point)', () => {
    const isDirty = () => session.file.getState().dirtyCanvases.size > 0;

    it('undo back to initial state clears dirty flag', () => {
      // Fresh project — not dirty
      expect(isDirty()).toBe(false);

      // Add a node (marks dirty via updateCanvasData)
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-a',
        type: 'compute/service',
        displayName: 'Dirty A',
        position: { x: 0, y: 0 },
      });
      expect(isDirty()).toBe(true);

      // Undo — back to initial (save-point version 0)
      session.history.getState().undo();
      expect(isDirty()).toBe(false);
    });

    it('undo then redo re-marks dirty', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-b',
        type: 'compute/service',
        displayName: 'Dirty B',
        position: { x: 0, y: 0 },
      });

      session.history.getState().undo();
      expect(isDirty()).toBe(false);

      // Redo — version moves away from save point again
      session.history.getState().redo();
      expect(isDirty()).toBe(true);
    });

    it('save then edit then undo clears dirty flag', async () => {
      // Add node and save
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-c',
        type: 'compute/service',
        displayName: 'Dirty C',
        position: { x: 0, y: 0 },
      });

      const fs = session.file.getState().fs!;
      await session.file.getState().saveCanvas(fs, ROOT_CANVAS_KEY);
      expect(isDirty()).toBe(false);

      // New edit after save
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-d',
        type: 'compute/service',
        displayName: 'Dirty D',
        position: { x: 0, y: 0 },
      });
      expect(isDirty()).toBe(true);

      // Undo the post-save edit — back to save point
      session.history.getState().undo();
      expect(isDirty()).toBe(false);
    });

    it('multiple edits require matching number of undos to reach save point', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-e',
        type: 'compute/service',
        displayName: 'Dirty E',
        position: { x: 0, y: 0 },
      });
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-f',
        type: 'compute/service',
        displayName: 'Dirty F',
        position: { x: 10, y: 10 },
      });

      // One undo — still dirty (one edit remains past save point)
      session.history.getState().undo();
      expect(isDirty()).toBe(true);

      // Second undo — clean
      session.history.getState().undo();
      expect(isDirty()).toBe(false);
    });

    it('a canvas dirty when history is cleared stays dirty after an edit and its undo', () => {
      session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'unsaved', type: 'compute/service' });
      expect(isDirty()).toBe(true);

      // Navigation clears history; the unsaved node is still in memory, not on disk.
      session.history.getState().clear();

      session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'after-nav', type: 'compute/service' });
      session.history.getState().undo();

      expect(isDirty()).toBe(true);
    });

    it('a canvas clean when history is cleared is clean again after an edit and its undo', () => {
      session.history.getState().clear();

      session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'temp', type: 'compute/service' });
      session.history.getState().undo();

      expect(isDirty()).toBe(false);
    });

    it('undo past save point marks dirty again', async () => {
      // Add node and save (save point at version 1)
      session.graph.getState().addNode(ROOT_CANVAS_KEY, {
        id: 'dirty-g',
        type: 'compute/service',
        displayName: 'Dirty G',
        position: { x: 0, y: 0 },
      });
      const fs = session.file.getState().fs!;
      await session.file.getState().saveCanvas(fs, ROOT_CANVAS_KEY);
      expect(isDirty()).toBe(false);

      // Undo past the save point — data diverges from saved state
      session.history.getState().undo();
      expect(isDirty()).toBe(true);

      // Redo back to save point — clean again
      session.history.getState().redo();
      expect(isDirty()).toBe(false);
    });
  });
  describe('nested batches', () => {
    it('clear() after an unbalanced beginBatch restores normal pushes', async () => {
      await setupStores();
      session.history.getState().beginBatch();
      session.history.getState().clear();
      session.graph.getState().addNode(ROOT_CANVAS_KEY, { id: 'n1', type: 'compute/service' });
      expect(session.history.getState().undoStack.length).toBe(1);
    });

    it('nested batches produce one undo entry', async () => {
      await setupStores();
      const h = session.history.getState();
      const g = session.graph.getState();
      h.beginBatch();
      h.beginBatch();
      g.addNode(ROOT_CANVAS_KEY, { id: 'n1', type: 'compute/service' });
      g.addNode(ROOT_CANVAS_KEY, { id: 'n2', type: 'compute/service' });
      h.commitBatch();
      expect(session.history.getState().undoStack.length).toBe(0);
      g.addNode(ROOT_CANVAS_KEY, { id: 'n3', type: 'compute/service' });
      h.commitBatch();
      expect(session.history.getState().undoStack.length).toBe(1);

      h.undo();
      const ids = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.map((n) => n.id);
      expect(ids).toEqual(['node-a']);
    });
  });
});
