import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { defaultSession } from '@/session/bridge';
import path from 'node:path';
import { rmSync } from 'node:fs';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { useDiffStore } from '@/store/diffStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { useNavigationStore } from '@/store/navigationStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { contentHash } from '@/storage/contentHash';
import type { DiskChange } from '@/storage/diskWatcher';
import { useBaseStore } from '@/store/baseStore';
import { getCombined } from '@/store/combinedCanvas';
import { copyFixtureGroup, fixtureGitHub } from '../../helpers/fixturePins';
import { memorySource } from '@/platform/projectSource';

const M = 'archcanvas/main.yaml';
const S = 'archcanvas/svc-api.yaml';
const svcRef = { id: 'svc-api', ref: 'svc-api.yaml' };
const db = { id: 'db', type: 'data/database' };

function yamlOf(data: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas(data as any);
}
const mainWith = (...extra: unknown[]) => yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [svcRef, db, ...extra] });
const svcYaml = (displayName = 'API Service') => yamlOf({ id: 'svc-api', type: 'compute/service', displayName });

const file = () => useFileStore.getState();
const sync = () => useDiskSyncStore.getState();
const graph = () => useGraphStore.getState();
const nodeIds = (id: string) => file().getCanvas(id)!.data.nodes!.map((n) => n.id);

describe('diskSyncStore', () => {
  let fs: InMemoryFileSystem;
  const change = async (p: string): Promise<DiskChange> => ({ path: p, content: await fs.readFile(p) });
  const gone = (p: string): DiskChange => ({ path: p, content: null });

  beforeEach(async () => {
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null });
    useHistoryStore.getState().clear();
    useNavigationStore.setState({ currentCanvasId: ROOT_CANVAS_KEY });
    useDiffStore.getState().clear();
    sync().reset();
    fs = new InMemoryFileSystem('Test');
    fs.seed({ [M]: mainWith(), [S]: svcYaml() });
    await file().openProject(memorySource(fs));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sync().reset();
  });

  it('reloads a clean canvas as one undoable step', async () => {
    fs.seed({ [M]: mainWith({ id: 'cache', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('cache');
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
    expect(file().project!.root.data.nodes!.map((n) => n.id)).toContain('cache');
    useHistoryStore.getState().undo();
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('cache');
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
    useHistoryStore.getState().redo();
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
  });

  it('an agent change after navigating away and back raises a conflict instead of reloading over unsaved edits', async () => {
    useNavigationStore.setState({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }] });
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    useNavigationStore.getState().diveIn('svc-api');
    useNavigationStore.getState().goUp();
    graph().addNode(ROOT_CANVAS_KEY, { id: 'temp', type: 'data/cache' });
    useHistoryStore.getState().undo();

    fs.seed({ [M]: mainWith({ id: 'cache', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);

    expect(sync().conflicts.get(ROOT_CANVAS_KEY)?.kind).toBe('changed');
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('mine');
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('cache');
  });

  describe('a reload of a canvas that is not on screen', () => {
    const agent = () => svcYaml('Agent rename');

    it("records no undo step and leaves the current canvas's undo and redo stacks alone", async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'r1', type: 'data/cache' });
      graph().addNode(ROOT_CANVAS_KEY, { id: 'r2', type: 'data/cache' });
      useHistoryStore.getState().undo();
      const { undoStack, redoStack } = useHistoryStore.getState();
      fs.seed({ [S]: agent() });
      await sync().applyBatch([await change(S)]);
      expect(file().getCanvas('svc-api')!.data.displayName).toBe('Agent rename');
      expect(file().dirtyCanvases.has('svc-api')).toBe(false);
      expect(useHistoryStore.getState().undoStack).toEqual(undoStack);
      expect(useHistoryStore.getState().redoStack).toEqual(redoStack);

      useHistoryStore.getState().undo();
      expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('r1');
      expect(file().getCanvas('svc-api')!.data.displayName).toBe('Agent rename');
      expect(file().dirtyCanvases.has('svc-api')).toBe(false);
    });

    it("undo then save keeps the agent's version of the off-screen file", async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [S]: agent() });
      await sync().applyBatch([await change(S)]);
      useHistoryStore.getState().undo();
      await file().save();
      expect(await fs.readFile(S)).toBe(agent());
      expect(file().error).toBeNull();
    });

    it('drops older history entries of the reloaded canvas', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      await file().saveCanvas(fs, 'svc-api');
      expect(useHistoryStore.getState().undoStack.some((e) => e.canvasId === 'svc-api')).toBe(true);
      fs.seed({ [S]: agent() });
      await sync().applyBatch([await change(S)]);
      expect(useHistoryStore.getState().undoStack.some((e) => e.canvasId === 'svc-api')).toBe(false);
    });

    it('loadFromDisk on an off-screen canvas records no undo step', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      fs.seed({ [S]: agent() });
      await sync().applyBatch([await change(S)]);
      expect(sync().conflicts.has('svc-api')).toBe(true);
      await sync().loadFromDisk('svc-api');
      expect(file().getCanvas('svc-api')!.data.displayName).toBe('Agent rename');
      expect(file().dirtyCanvases.has('svc-api')).toBe(false);
      expect(useHistoryStore.getState().undoStack).toHaveLength(0);
    });

    it('a reload of the subsystem on screen stays undoable', async () => {
      useNavigationStore.setState({ currentCanvasId: 'svc-api' });
      fs.seed({ [S]: agent() });
      await sync().applyBatch([await change(S)]);
      expect(useHistoryStore.getState().undoStack).toHaveLength(1);
      useHistoryStore.getState().undo();
      expect(file().getCanvas('svc-api')!.data.displayName).toBe('API Service');
      expect(file().dirtyCanvases.has('svc-api')).toBe(true);
    });
  });

  it('applying the same change twice leaves a single undo entry', async () => {
    fs.seed({ [M]: mainWith({ id: 'cache', type: 'data/cache' }) });
    const c = await change(M);
    await sync().applyBatch([c]);
    await sync().applyBatch([c]);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
    expect(sync().conflicts.size).toBe(0);
  });

  it('raises a changed conflict when the canvas has unsaved edits', async () => {
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
    const c = await change(M);
    await sync().applyBatch([c]);
    expect(sync().conflicts.get(ROOT_CANVAS_KEY)).toMatchObject({
      kind: 'changed',
      origin: 'watch',
      disk: { content: c.content },
    });
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('mine');
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('theirs');
  });

  it("a newer external change replaces the pending conflict's disk version", async () => {
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    fs.seed({ [M]: mainWith({ id: 'first', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);
    fs.seed({ [M]: mainWith({ id: 'second', type: 'data/cache' }) });
    const second = await change(M);
    await sync().applyBatch([second]);
    expect(sync().conflicts.get(ROOT_CANVAS_KEY)!.disk!.content).toBe(second.content);
    await sync().loadFromDisk(ROOT_CANVAS_KEY);
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('second');
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('first');
  });

  it('loadFromDisk applies the disk version as a clean, undoable step', async () => {
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);
    await sync().loadFromDisk(ROOT_CANVAS_KEY);
    expect(nodeIds(ROOT_CANVAS_KEY)).toEqual(['svc-api', 'db', 'theirs']);
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
    expect(sync().conflicts.size).toBe(0);
    useHistoryStore.getState().undo();
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('mine');
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('theirs');
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  it('keepMine acknowledges the disk version', async () => {
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    const c = (fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) }), await change(M));
    await sync().applyBatch([c]);
    const before = file().getCanvas(ROOT_CANVAS_KEY)!.data;
    sync().keepMine(ROOT_CANVAS_KEY);
    expect(sync().watchedPaths().get(M)).toBe(contentHash(c.content!));
    expect(sync().conflicts.size).toBe(0);
    expect(file().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
  });

  describe('Keep mine always leaves the canvas with unsaved changes', () => {
    it('after the edits were undone back to the save point', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)]);
      useHistoryStore.getState().undo();
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      sync().keepMine(ROOT_CANVAS_KEY);
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
      // No history state matches the disk version, so redo and undo never mark it clean.
      useHistoryStore.getState().redo();
      useHistoryStore.getState().undo();
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
      await file().save();
      expect(await fs.readFile(M)).not.toContain('theirs');
    });

    it('for a full-reload conflict raised while only a subsystem has edits', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      fs.seed({ [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, projects: { other: { path: '../other' } }, nodes: [svcRef, db] }) });
      await sync().applyBatch([await change(M)]);
      expect(sync().conflicts.get(ROOT_CANVAS_KEY)?.fullReload).toBe(true);
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      sync().keepMine(ROOT_CANVAS_KEY);
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
      await file().save();
      expect(file().error).toBeNull();
      expect(await fs.readFile(M)).not.toContain('projects');
    });
  });

  it('compare passes a base that differs only in the conflicted canvas', async () => {
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);
    const spy = vi.spyOn(useDiffStore.getState(), 'computeFromCanvases').mockImplementation(() => {});
    sync().compare(ROOT_CANVAS_KEY);
    expect(spy).toHaveBeenCalledTimes(1);
    const [base, ref] = spy.mock.calls[0];
    expect(ref).toBe('disk');
    expect(base.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)).toContain('theirs');
    expect(base.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)).not.toContain('mine');
    expect(base.get('svc-api')).toBe(file().getCanvas('svc-api')!.data);
  });

  describe('the disk compare overlay ends with its conflict', () => {
    const diff = () => useDiffStore.getState();
    const compared = async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)]);
      sync().compare(ROOT_CANVAS_KEY);
      expect(diff().enabled).toBe(true);
      expect(diff().baseRef).toBe('disk');
    };

    it('Keep mine', async () => {
      await compared();
      sync().keepMine(ROOT_CANVAS_KEY);
      expect(diff().enabled).toBe(false);
      expect(diff().canvasDiffs.size).toBe(0);
    });

    it('Load from disk', async () => {
      await compared();
      await sync().loadFromDisk(ROOT_CANVAS_KEY);
      expect(diff().enabled).toBe(false);
      expect(diff().baseCanvases.size).toBe(0);
    });

    it('Overwrite', async () => {
      await compared();
      await file().saveCanvas(fs, ROOT_CANVAS_KEY).catch(() => {});
      await sync().overwrite(ROOT_CANVAS_KEY);
      expect(diff().enabled).toBe(false);
    });

    it('a revert to the known version', async () => {
      const original = await fs.readFile(M);
      await compared();
      await sync().applyBatch([{ path: M, content: original }]);
      expect(sync().conflicts.size).toBe(0);
      expect(diff().enabled).toBe(false);
    });

    it('a clean reload once the edits are undone', async () => {
      await compared();
      useHistoryStore.getState().undo();
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      fs.seed({ [M]: mainWith({ id: 'newer', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)]);
      expect(sync().conflicts.size).toBe(0);
      expect(diff().enabled).toBe(false);
    });

    it('a newer disk version replacing the conflict', async () => {
      await compared();
      fs.seed({ [M]: mainWith({ id: 'newer', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)]);
      expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(true);
      expect(diff().enabled).toBe(false);
    });

    it('the file becoming unreadable', async () => {
      await compared();
      await sync().applyBatch([{ path: M, content: 'nodes: [' }]);
      expect(diff().enabled).toBe(false);
    });

    it('reset', async () => {
      await compared();
      sync().reset();
      expect(diff().enabled).toBe(false);
    });

    it('a full reload', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      fs.seed({ [S]: svcYaml('Theirs') });
      await sync().applyBatch([await change(S)]);
      sync().compare('svc-api');
      expect(diff().enabled).toBe(true);
      fs.seed({ [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, projects: { other: { path: '../other' } }, nodes: [svcRef, db] }) });
      await sync().applyBatch([await change(M)]);
      expect(sync().conflicts.get(ROOT_CANVAS_KEY)?.fullReload).toBe(true);
      await sync().loadFromDisk(ROOT_CANVAS_KEY);
      expect(diff().enabled).toBe(false);
    });

    it('leaves a git diff alone when a conflict ends', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)]);
      diff().computeFromCanvases(new Map(), 'main');
      sync().keepMine(ROOT_CANVAS_KEY);
      expect(diff().enabled).toBe(true);
      expect(diff().baseRef).toBe('main');
    });

    it("save() recomputes a git diff against the same ref, and never recomputes the disk compare", async () => {
      diff().computeFromCanvases(new Map([[ROOT_CANVAS_KEY, { nodes: [] }]]), 'main');
      graph().addNode(ROOT_CANVAS_KEY, { id: 'saved', type: 'data/cache' });
      await file().save();
      expect(diff().baseRef).toBe('main');
      expect(diff().enabled).toBe(true);
      expect(diff().canvasDiffs.get(ROOT_CANVAS_KEY)!.nodes.get('saved')?.status).toBe('added');

      await compared();
      const compute = vi.spyOn(useDiffStore.getState(), 'computeFromCanvases');
      await file().save();
      expect(compute).not.toHaveBeenCalled();
      expect(diff().baseRef).toBe('disk');
    });
  });

  it('an unparseable change makes the canvas read-only and keeps the last good data', async () => {
    const hashBefore = sync().watchedPaths().get(M);
    const before = file().getCanvas(ROOT_CANVAS_KEY)!.data;
    await sync().applyBatch([{ path: M, content: 'nodes: [unclosed' }]);
    expect(sync().readOnly.get(ROOT_CANVAS_KEY)!.code).toBe('file-unparseable');
    expect(file().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(sync().watchedPaths().get(M)).toBe(hashBefore);
  });

  it('a schema-invalid change is read-only with file-invalid', async () => {
    await sync().applyBatch([{ path: M, content: 'apiVersion: v1\nnodes: 5\n' }]);
    expect(sync().readOnly.get(ROOT_CANVAS_KEY)!.code).toBe('file-invalid');
  });

  describe('a main.yaml that lost its identity line', () => {
    const unmark = (text: string) => text.replace(/^apiVersion: archcanvas\/v1\n/m, '');
    const unmarked = () => unmark(mainWith({ id: 'cache', type: 'data/cache' }));
    const missingLine = { code: 'file-invalid', file: M, message: expect.stringContaining('"apiVersion: archcanvas/v1"') };

    it('found by a poll, makes the root read-only, naming the line, and loads nothing', async () => {
      expect(unmarked()).not.toContain('apiVersion');
      fs.seed({ [M]: unmarked() });
      await sync().applyBatch([await change(M)]);
      expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject(missingLine);
      expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('cache');
    });

    it('with unsaved edits, is read-only rather than a conflict, and is never saved over', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: unmarked() });
      await sync().applyBatch([await change(M)]);
      expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject(missingLine);
      expect(sync().conflicts.size).toBe(0);
      await expect(file().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(/^Cannot save /);
      expect(await fs.readFile(M)).toBe(unmarked());
    });

    it('found by a save before any poll, is read-only, not a conflict to overwrite', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: unmarked() });
      await expect(file().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(/^Cannot save /);
      expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject(missingLine);
      expect(sync().conflicts.size).toBe(0);
      expect(await fs.readFile(M)).toBe(unmarked());
    });

    it('in a change that would reload the whole project, reloads nothing', async () => {
      const original = file().loadProject;
      const spy = vi.fn(async () => {});
      useFileStore.setState({ loadProject: spy });
      try {
        const extending = `${unmarked()}extends: base\n`;
        fs.seed({ [M]: extending });
        await sync().applyBatch([{ path: M, content: extending }]);
        expect(spy).not.toHaveBeenCalled();
        expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject(missingLine);
      } finally {
        useFileStore.setState({ loadProject: original });
      }
    });

    it('clears on the next poll that finds the line again', async () => {
      fs.seed({ [M]: unmarked() });
      await sync().applyBatch([await change(M)]);
      fs.seed({ [M]: mainWith({ id: 'cache', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)]);
      expect(sync().readOnly.size).toBe(0);
      expect(nodeIds(ROOT_CANVAS_KEY)).toContain('cache');
    });

    it('a subsystem file needs no such line', async () => {
      fs.seed({ [S]: svcYaml('Renamed') });
      await sync().applyBatch([await change(S)]);
      expect(sync().readOnly.size).toBe(0);
    });
  });

  it('read-only wins over a pending conflict', async () => {
    graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
    fs.seed({ [M]: mainWith({ id: 'theirs', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);
    await sync().applyBatch([{ path: M, content: 'nodes: [unclosed' }]);
    expect(sync().readOnly.has(ROOT_CANVAS_KEY)).toBe(true);
    expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(false);
  });

  describe('undo and redo on a read-only canvas', () => {
    const breakMain = async () => {
      await sync().applyBatch([{ path: M, content: 'nodes: [' }]);
      expect(sync().readOnly.has(ROOT_CANVAS_KEY)).toBe(true);
    };

    it('undo does nothing', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      await file().save();
      await breakMain();
      const { undoStack, redoStack } = useHistoryStore.getState();
      const data = file().getCanvas(ROOT_CANVAS_KEY)!.data;
      useHistoryStore.getState().undo();
      expect(file().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(data);
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      expect(useHistoryStore.getState().undoStack).toBe(undoStack);
      expect(useHistoryStore.getState().redoStack).toBe(redoStack);
    });

    it('redo does nothing', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      useHistoryStore.getState().undo();
      await breakMain();
      const { undoStack, redoStack } = useHistoryStore.getState();
      const data = file().getCanvas(ROOT_CANVAS_KEY)!.data;
      useHistoryStore.getState().redo();
      expect(file().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(data);
      expect(useHistoryStore.getState().undoStack).toBe(undoStack);
      expect(useHistoryStore.getState().redoStack).toBe(redoStack);
    });
  });

  it('a file that parses again reloads and clears read-only', async () => {
    await sync().applyBatch([{ path: M, content: 'nodes: [unclosed' }]);
    fs.seed({ [M]: mainWith({ id: 'fresh', type: 'data/cache' }) });
    await sync().applyBatch([await change(M)]);
    expect(sync().readOnly.size).toBe(0);
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('fresh');
  });

  it('a revert to the known version clears read-only and the conflict', async () => {
    const original = await fs.readFile(M);
    await sync().applyBatch([{ path: M, content: 'nodes: [unclosed' }]);
    const before = file().getCanvas(ROOT_CANVAS_KEY)!.data;
    await sync().applyBatch([{ path: M, content: original }]);
    expect(sync().readOnly.size).toBe(0);
    expect(sync().conflicts.size).toBe(0);
    expect(file().getCanvas(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('deleting the file behind an invalid ref leaves the issue as ref-invalid', async () => {
    fs.seed({ [M]: mainWith({ id: 'old', ref: 'legacy.yml' }), 'archcanvas/legacy.yml': svcYaml() });
    await file().openProject(memorySource(fs));
    expect(file().project!.errors).toContainEqual(expect.objectContaining({ code: 'ref-invalid', target: 'legacy.yml' }));
    await sync().applyBatch([gone('archcanvas/legacy.yml')]);
    const codes = file().project!.errors.map((e) => e.code);
    expect(codes).toContain('ref-invalid');
    expect(codes).not.toContain('ref-load-failed');
  });

  it('deleting a clean subsystem file unloads it', async () => {
    await sync().applyBatch([gone(S)]);
    expect(file().project!.canvases.has('svc-api')).toBe(false);
    expect(file().project!.errors).toContainEqual(expect.objectContaining({ code: 'ref-load-failed', file: M }));
  });

  it('deleting a subsystem with unsaved edits raises a deleted conflict', async () => {
    graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
    expect(file().dirtyCanvases.has('svc-api')).toBe(true);
    await sync().applyBatch([gone(S)]);
    expect(sync().conflicts.get('svc-api')).toMatchObject({ kind: 'deleted', disk: null });
    sync().keepMine('svc-api');
    expect(sync().watchedPaths().has(S)).toBe(true);
    expect(sync().watchedPaths().get(S)).toBeUndefined();

    await sync().applyBatch([gone(S)]);
    expect(sync().conflicts.size).toBe(0);
  });

  it('undo is not stuck on history entries of an unloaded canvas', async () => {
    graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
    graph().addNode(ROOT_CANVAS_KEY, { id: 'r1', type: 'data/cache' });
    graph().addNode(ROOT_CANVAS_KEY, { id: 'r2', type: 'data/cache' });
    await file().saveCanvas(fs, 'svc-api');
    await sync().applyBatch([gone(S)]);
    expect(file().project!.canvases.has('svc-api')).toBe(false);
    expect(useHistoryStore.getState().undoStack.every((e) => e.canvasId === ROOT_CANVAS_KEY)).toBe(true);

    useHistoryStore.getState().undo();
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('r2');
    useHistoryStore.getState().undo();
    expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('r1');
    expect(useHistoryStore.getState().canUndo).toBe(false);
    useHistoryStore.getState().redo();
    expect(nodeIds(ROOT_CANVAS_KEY)).toContain('r1');
  });

  it('loadFromDisk on a deleted conflict unloads the canvas', async () => {
    graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
    await sync().applyBatch([gone(S)]);
    await sync().loadFromDisk('svc-api');
    expect(file().project!.canvases.has('svc-api')).toBe(false);
    expect(sync().conflicts.size).toBe(0);
  });

  it('deleting main.yaml makes the root read-only', async () => {
    await sync().applyBatch([gone(M)]);
    expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject({ code: 'ref-load-failed', file: M, target: M });
    expect(file().project).not.toBeNull();
  });

  describe('main.yaml deleted while the root has unsaved edits', () => {
    beforeEach(async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      await fs.deleteFile(M);
      await sync().applyBatch([gone(M)]);
    });

    it('raises a deleted conflict, not read-only', () => {
      expect(sync().conflicts.get(ROOT_CANVAS_KEY)).toMatchObject({ kind: 'deleted', disk: null, origin: 'watch' });
      expect(sync().readOnly.size).toBe(0);
    });

    it('Keep mine re-creates main.yaml on save', async () => {
      sync().keepMine(ROOT_CANVAS_KEY);
      await file().save();
      expect(file().error).toBeNull();
      expect(await fs.readFile(M)).toContain('id: mine');
      expect(sync().conflicts.size).toBe(0);
    });

    it('Load from disk does nothing: there is no root on disk to load', async () => {
      await sync().loadFromDisk(ROOT_CANVAS_KEY);
      expect(file().getRootCanvas()).toBeDefined();
      expect(nodeIds(ROOT_CANVAS_KEY)).toContain('mine');
      expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(true);
    });
  });

  it('changes to paths with no loaded canvas are ignored', async () => {
    const before = file().project;
    await sync().applyBatch([{ path: 'archcanvas/unrelated.yaml', content: 'x: 1' }]);
    expect(file().project).toBe(before);
    expect(sync().conflicts.size).toBe(0);
    expect(sync().readOnly.size).toBe(0);
  });

  it('watchedPaths skips canvases without a file', () => {
    file().initializeEmptyProject('Empty');
    expect(sync().watchedPaths().size).toBe(0);
  });

  it("an extending project's file is parsed with PatchCanvas", async () => {
    // A copy of the group: opening the project downloads its pinned base into it.
    const group = copyFixtureGroup('extends');
    vi.stubGlobal('fetch', fixtureGitHub().fetch);
    try {
      const dir = path.join(group, 'cluster');
      await file().openProject(memorySource(new NodeFileSystem(dir)));
      expect(file().project?.extends).toBe('app');
      await vi.waitFor(() => expect(useBaseStore.getState().status).toBe('ready'));
      const text = await new NodeFileSystem(dir).readFile(M);
      // A typeless enrich entry: valid as a patch, rejected by the strict schema.
      const withEntry = text.replace(/\nedges:/, '\n  - id: api\n    displayName: Enriched\nedges:');
      expect(withEntry).not.toBe(text);
      await sync().applyBatch([{ path: M, content: withEntry }]);
      expect(sync().readOnly.size).toBe(0);
      expect(file().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.some((n) => n.id === 'api')).toBe(true);
      // The entry enriches the base's `api` in the combined view.
      expect(useBaseStore.getState().status).toBe('ready');
      const api = getCombined(defaultSession(), ROOT_CANVAS_KEY)!.canvas.nodes!.find((n) => n.id === 'api') as { type?: string; displayName?: string };
      expect(api).toMatchObject({ type: 'compute/service', displayName: 'Enriched' });
    } finally {
      vi.unstubAllGlobals();
      useBaseStore.getState().reset();
      rmSync(group, { recursive: true, force: true });
    }
  });

  describe('save-time check', () => {
    const other = () => mainWith({ id: 'theirs', type: 'data/cache' });

    it('save after an external change raises a save conflict and writes nothing', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: other() });
      await expect(file().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(/^File changed on disk:/);
      expect(await fs.readFile(M)).toBe(other());
      expect(sync().conflicts.get(ROOT_CANVAS_KEY)).toMatchObject({ origin: 'save', kind: 'changed' });
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
    });

    it('save right after a broken write makes the canvas read-only and leaves the file alone', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: 'nodes: [' });
      await expect(file().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(
        "Cannot save archcanvas/main.yaml: the file on disk can't be read, so it is not overwritten",
      );
      expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject({ code: 'file-unparseable', file: M });
      expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(false);
      // No conflict, so there is nothing to overwrite.
      await sync().overwrite(ROOT_CANVAS_KEY);
      expect(await fs.readFile(M)).toBe('nodes: [');
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
    });

    it('save right after a schema-invalid write makes the canvas read-only', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: 'apiVersion: v1\nnodes: 5\n' });
      await expect(file().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(/^Cannot save /);
      expect(sync().readOnly.get(ROOT_CANVAS_KEY)!.code).toBe('file-invalid');
      expect(sync().conflicts.size).toBe(0);
      expect(await fs.readFile(M)).toBe('apiVersion: v1\nnodes: 5\n');
    });

    it('compare logs a disk version that does not parse instead of ignoring it', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const compute = vi.spyOn(useDiffStore.getState(), 'computeFromCanvases').mockImplementation(() => {});
      useDiskSyncStore.setState({
        conflicts: new Map([[ROOT_CANVAS_KEY, {
          canvasId: ROOT_CANVAS_KEY, filePath: M, kind: 'changed', origin: 'save', disk: { content: 'nodes: [', hash: 'h' },
        }]]),
      });
      sync().compare(ROOT_CANVAS_KEY);
      expect(compute).not.toHaveBeenCalled();
      expect(err).toHaveBeenCalledWith(expect.stringContaining('[diskSync]'), expect.anything());
    });

    it("overwrite writes the app's version", async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: other() });
      await file().saveCanvas(fs, ROOT_CANVAS_KEY).catch(() => {});
      await sync().overwrite(ROOT_CANVAS_KEY);
      const ids = (await fs.readFile(M)).includes('id: mine');
      expect(ids).toBe(true);
      expect(await fs.readFile(M)).not.toContain('theirs');
      expect(file().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      expect(sync().conflicts.has(ROOT_CANVAS_KEY)).toBe(false);
    });

    it('save after an external deletion raises a deleted conflict; overwrite re-creates the file', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      await fs.deleteFile(S);
      await expect(file().saveCanvas(fs, 'svc-api')).rejects.toThrow(/^File changed on disk:/);
      expect(sync().conflicts.get('svc-api')).toMatchObject({ origin: 'save', kind: 'deleted' });
      expect(await fs.exists(S)).toBe(false);
      await sync().overwrite('svc-api');
      expect(await fs.exists(S)).toBe(true);
    });

    it('a canvas created in the app whose path now exists on disk is a conflict', async () => {
      file().registerCanvas('fresh', 'archcanvas/fresh.yaml', { id: 'fresh', type: 'compute/service' } as never);
      fs.seed({ 'archcanvas/fresh.yaml': svcYaml('Theirs') });
      await expect(file().saveCanvas(fs, 'fresh')).rejects.toThrow(/^File changed on disk:/);
      expect(sync().conflicts.get('fresh')).toMatchObject({ origin: 'save', kind: 'changed' });
    });

    it('a canvas created in the app with no file on disk saves', async () => {
      file().registerCanvas('fresh', 'archcanvas/fresh.yaml', { id: 'fresh', type: 'compute/service' } as never);
      await file().saveCanvas(fs, 'fresh');
      expect(await fs.exists('archcanvas/fresh.yaml')).toBe(true);
    });

    it('a read-only canvas is never written', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      const before = await fs.readFile(M);
      useDiskSyncStore.setState({
        readOnly: new Map([[ROOT_CANVAS_KEY, { code: 'file-unparseable', severity: 'error', file: M, message: 'bad' }]]),
      });
      await expect(file().saveCanvas(fs, ROOT_CANVAS_KEY)).rejects.toThrow(/^Cannot save /);
      expect(await fs.readFile(M)).toBe(before);
    });

    it('a normal save updates diskHash', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      await file().saveCanvas(fs, ROOT_CANVAS_KEY);
      expect(sync().watchedPaths().get(M)).toBe(contentHash(await fs.readFile(M)));
    });

    it('save() reports a conflicted canvas in the error summary', async () => {
      graph().addNode(ROOT_CANVAS_KEY, { id: 'mine', type: 'data/cache' });
      fs.seed({ [M]: other() });
      await file().save();
      expect(file().error).toContain('File changed on disk:');
    });

    it('an empty in-memory project saves without a conflict, even if the stub fs reads as empty', async () => {
      const stub = {
        exists: async () => false,
        readFile: async () => '',
        writeFile: vi.fn(async () => {}),
        mkdir: async () => {},
      } as unknown as InMemoryFileSystem;
      file().initializeEmptyProject('Empty');
      file().markDirty(ROOT_CANVAS_KEY);
      await file().saveCanvas(stub, ROOT_CANVAS_KEY);
      expect(sync().conflicts.size).toBe(0);
      expect(stub.writeFile).toHaveBeenCalled();
    });
  });

  describe('structure changes', () => {
    const C = 'archcanvas/cache.yaml';
    const I = 'archcanvas/cache-inner.yaml';
    const cacheRef = { id: 'cache', ref: 'cache.yaml' };
    const cacheYaml = (...nodes: unknown[]) =>
      yamlOf({ id: 'cache', type: 'compute/service', displayName: 'Cache', ...(nodes.length ? { nodes } : {}) });
    const errors = () => file().project!.errors;
    const withExtends = () => `${mainWith()}extends: base\n`;

    it('an added subsystem and its file in one batch load clean', async () => {
      fs.seed({ [M]: mainWith(cacheRef), [C]: cacheYaml() });
      await sync().applyBatch([await change(M), await change(C)]);
      expect(file().project!.canvases.has('cache')).toBe(true);
      expect(file().dirtyCanvases.has('cache')).toBe(false);
      expect(file().getCanvas('cache')!.diskHash).toBeDefined();
    });

    it('nested refs of an added subsystem load too', async () => {
      fs.seed({
        [M]: mainWith(cacheRef),
        [C]: cacheYaml({ id: 'cache-inner', ref: 'cache-inner.yaml' }),
        [I]: yamlOf({ id: 'cache-inner', type: 'compute/service' }),
      });
      await sync().applyBatch([await change(M), await change(C)]);
      expect(file().project!.canvases.has('cache')).toBe(true);
      expect(file().project!.canvases.has('cache-inner')).toBe(true);
    });

    it('a ref whose file arrives on a later poll loads after one retry', async () => {
      fs.seed({ [M]: mainWith(cacheRef) });
      await sync().applyBatch([await change(M)]);
      expect(errors().some((e) => e.code === 'ref-load-failed')).toBe(false);
      expect(sync().watchedPaths().has(C)).toBe(true);
      expect(sync().watchedPaths().get(C)).toBeUndefined();
      fs.seed({ [C]: cacheYaml() });
      await sync().applyBatch([await change(C)]);
      expect(file().project!.canvases.has('cache')).toBe(true);
      expect(errors().some((e) => e.code === 'ref-load-failed')).toBe(false);
      await sync().retryPending();
      expect(errors().some((e) => e.code === 'ref-load-failed')).toBe(false);
    });

    it('a ref whose file never arrives is reported after one retry', async () => {
      fs.seed({ [M]: mainWith(cacheRef) });
      await sync().applyBatch([await change(M)]);
      await sync().retryPending();
      expect(errors()).toContainEqual(expect.objectContaining({ code: 'ref-load-failed', target: C }));
      await sync().retryPending();
      expect(errors().filter((e) => e.target === C)).toHaveLength(1);
    });

    it('applyBatch schedules the retry itself', async () => {
      vi.useFakeTimers();
      try {
        fs.seed({ [M]: mainWith(cacheRef) });
        await sync().applyBatch([await change(M)]);
        expect(errors().some((e) => e.code === 'ref-load-failed')).toBe(false);
        await vi.advanceTimersByTimeAsync(3000);
        expect(errors().some((e) => e.code === 'ref-load-failed' && e.target === C)).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a deleted subsystem that reappears loads and its issue clears', async () => {
      await sync().applyBatch([gone(S)]);
      expect(errors()).toContainEqual(expect.objectContaining({ code: 'ref-load-failed', target: S }));
      fs.seed({ [S]: svcYaml() });
      await sync().applyBatch([await change(S)]);
      expect(file().project!.canvases.has('svc-api')).toBe(true);
      expect(errors().some((e) => e.target === S)).toBe(false);
    });

    it('an added ref whose file does not parse is not loaded', async () => {
      fs.seed({ [M]: mainWith(cacheRef), [C]: 'nodes: [' });
      await sync().applyBatch([await change(M)]);
      expect(file().project!.canvases.has('cache')).toBe(false);
      expect(errors()).toContainEqual(expect.objectContaining({ code: 'file-unparseable', file: C }));
    });

    it('a dropped clean ref unloads its canvas', async () => {
      fs.seed({ [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [db] }) });
      await sync().applyBatch([await change(M)]);
      expect(file().project!.canvases.has('svc-api')).toBe(false);
      expect(errors()).toEqual([]);
    });

    const droppedMain = () => yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [db] });

    it('a dropped ref with unsaved edits and a file still on disk raises an unlinked conflict', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      fs.seed({ [M]: droppedMain() });
      await sync().applyBatch([await change(M)]);
      const disk = await fs.readFile(S);
      expect(sync().conflicts.get('svc-api')).toMatchObject({
        kind: 'unlinked',
        disk: { content: disk, hash: contentHash(disk) },
      });
      expect(file().project!.canvases.has('svc-api')).toBe(true);

      sync().keepMine('svc-api');
      expect(sync().watchedPaths().get(S)).toBe(contentHash(disk));
      await file().saveCanvas(fs, 'svc-api');
      expect(await fs.readFile(S)).toContain('inner');
      expect(sync().conflicts.size).toBe(0);
      fs.seed({ [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [db, { id: 'x', type: 'data/cache' }] }) });
      await sync().applyBatch([await change(M)]);
      expect(sync().conflicts.size).toBe(0);
    });

    it('loadFromDisk on an unlinked conflict unloads the canvas', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      fs.seed({ [M]: droppedMain() });
      await sync().applyBatch([await change(M)]);
      await sync().loadFromDisk('svc-api');
      expect(file().project!.canvases.has('svc-api')).toBe(false);
      expect(errors()).toEqual([]);
      expect(sync().conflicts.size).toBe(0);
    });

    it('a ref dropped and its file deleted in one batch, with unsaved edits, is deleted', async () => {
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      await fs.deleteFile(S);
      fs.seed({ [M]: droppedMain() });
      await sync().applyBatch([await change(M), gone(S)]);
      expect(sync().conflicts.get('svc-api')).toMatchObject({ kind: 'deleted', disk: null });
    });

    it('removing a ref node in the app is not reported when another file changes', async () => {
      fs.seed({ [M]: mainWith(cacheRef), [C]: cacheYaml() });
      await file().openProject(memorySource(fs));
      graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
      graph().removeNode(ROOT_CANVAS_KEY, 'svc-api');
      const undo = useHistoryStore.getState().undoStack.length;
      fs.seed({ [C]: cacheYaml({ id: 'more', type: 'data/cache' }) });
      await sync().applyBatch([await change(C)]);
      expect(sync().conflicts.size).toBe(0);
      expect(file().project!.canvases.has('svc-api')).toBe(true);
      // The cache reload is off screen, so it adds no undo step.
      expect(useHistoryStore.getState().undoStack.length).toBe(undo);
      expect(useHistoryStore.getState().undoStack.some((e) => e.canvasId === 'svc-api')).toBe(true);
    });

    it('a file still referenced by another canvas stays loaded when one ref is dropped', async () => {
      const A = 'archcanvas/a.yaml';
      const B = 'archcanvas/b.yaml';
      const SH = 'archcanvas/shared.yaml';
      const base = new InMemoryFileSystem('Test');
      base.seed({
        [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }] }),
        [A]: yamlOf({ id: 'a', type: 'compute/service', nodes: [{ id: 'sa', ref: 'shared.yaml' }] }),
        [B]: yamlOf({ id: 'b', type: 'compute/service', nodes: [{ id: 'sb', ref: 'shared.yaml' }] }),
        [SH]: yamlOf({ id: 'shared', type: 'compute/service' }),
      });
      await file().openProject(memorySource(base));
      graph().addNode('sa', { id: 'inner', type: 'data/cache' });
      base.seed({ [A]: yamlOf({ id: 'a', type: 'compute/service' }) });
      await sync().applyBatch([{ path: A, content: await base.readFile(A) }]);
      expect(sync().conflicts.size).toBe(0);
      expect(file().project!.byFile.has(SH)).toBe(true);
    });

    it('a cycle in the new version is reported as ref-cycle', async () => {
      fs.seed({ [M]: mainWith(cacheRef), [C]: cacheYaml({ id: 'again', ref: 'cache.yaml' }) });
      await sync().applyBatch([await change(M)]);
      expect(errors().some((e) => e.code === 'ref-cycle')).toBe(true);
    });

    describe('stale load issues are cleared once their cause is gone', () => {
      const cycles = () => errors().filter((e) => e.code === 'ref-cycle');

      it('ref-cycle, after the cycle is fixed', async () => {
        fs.seed({ [M]: mainWith(cacheRef), [C]: cacheYaml({ id: 'again', ref: 'cache.yaml' }) });
        await sync().applyBatch([await change(M)]);
        expect(cycles()).toHaveLength(1);
        fs.seed({ [C]: cacheYaml() });
        await sync().applyBatch([await change(C)]);
        expect(cycles()).toEqual([]);
      });

      it('ref-cycle found at open, after the cycle is fixed; an unrelated change keeps it until then', async () => {
        const A = 'archcanvas/a.yaml';
        const B = 'archcanvas/b.yaml';
        fs.seed({
          [M]: mainWith({ id: 'a', ref: 'a.yaml' }),
          [A]: yamlOf({ id: 'a', type: 'compute/service', nodes: [{ id: 'b', ref: 'b.yaml' }] }),
          [B]: yamlOf({ id: 'b', type: 'compute/service', nodes: [{ id: 'back', ref: 'a.yaml' }] }),
        });
        await file().openProject(memorySource(fs));
        const atOpen = cycles();
        expect(atOpen).toEqual([expect.objectContaining({ file: B, message: 'Circular reference detected: a.yaml' })]);
        fs.seed({ [S]: svcYaml('Renamed') });
        await sync().applyBatch([await change(S)]);
        expect(cycles()).toEqual(atOpen);
        fs.seed({ [B]: yamlOf({ id: 'b', type: 'compute/service' }) });
        await sync().applyBatch([await change(B)]);
        expect(cycles()).toEqual([]);
      });

      it('ref-load-failed, after the ref naming the file is removed', async () => {
        fs.seed({ [M]: mainWith(cacheRef) });
        await sync().applyBatch([await change(M)]);
        await sync().retryPending();
        expect(errors()).toContainEqual(expect.objectContaining({ code: 'ref-load-failed', target: C }));
        fs.seed({ [M]: mainWith() });
        await sync().applyBatch([await change(M)]);
        expect(errors()).toEqual([]);
      });

      it.each([
        ['file-unparseable', 'nodes: ['],
        ['file-invalid', 'id: cache\nnodes: 5\n'],
      ])('%s, after the ref naming the file is removed', async (code, broken) => {
        fs.seed({ [M]: mainWith(cacheRef), [C]: broken });
        await sync().applyBatch([await change(M)]);
        expect(errors()).toContainEqual(expect.objectContaining({ code, file: C }));
        fs.seed({ [M]: mainWith() });
        await sync().applyBatch([await change(M)]);
        expect(errors()).toEqual([]);
      });

      it("a dropped subsystem's own missing ref", async () => {
        fs.seed({ [M]: mainWith(cacheRef), [C]: cacheYaml({ id: 'cache-inner', ref: 'cache-inner.yaml' }) });
        await file().openProject(memorySource(fs));
        expect(errors()).toContainEqual(expect.objectContaining({ code: 'ref-load-failed', target: I }));
        fs.seed({ [M]: mainWith() });
        await sync().applyBatch([await change(M)]);
        expect(file().project!.canvases.has('cache')).toBe(false);
        expect(errors()).toEqual([]);
      });

      it('a file broken at open that is then deleted is reported as missing', async () => {
        fs.seed({ [S]: 'nodes: [' });
        await file().openProject(memorySource(fs));
        expect(errors()).toContainEqual(expect.objectContaining({ code: 'file-unparseable', file: S }));
        await fs.deleteFile(S);
        await sync().applyBatch([gone(S)]);
        expect(errors()).toEqual([
          expect.objectContaining({ code: 'ref-load-failed', file: M, target: S, message: "Failed to load ref 'svc-api.yaml': not found" }),
        ]);
      });
    });

    it('extends changed with nothing dirty reloads the whole project', async () => {
      const original = file().loadProject;
      const spy = vi.fn(async () => {});
      useFileStore.setState({ loadProject: spy });
      try {
        useHistoryStore.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
        fs.seed({ [M]: withExtends() });
        await sync().applyBatch([await change(M)]);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(useHistoryStore.getState().undoStack).toHaveLength(0);
        expect(sync().conflicts.size).toBe(0);
        expect(sync().readOnly.size).toBe(0);
      } finally {
        useFileStore.setState({ loadProject: original });
      }
    });

    it('extends changed with a dirty canvas raises one root conflict for a full reload', async () => {
      const original = file().loadProject;
      const spy = vi.fn(async () => {});
      useFileStore.setState({ loadProject: spy });
      try {
        graph().addNode('svc-api', { id: 'inner', type: 'data/cache' });
        fs.seed({ [M]: withExtends() });
        await sync().applyBatch([await change(M)]);
        expect(sync().conflicts.get(ROOT_CANVAS_KEY)!.fullReload).toBe(true);
        expect(spy).not.toHaveBeenCalled();
        await sync().loadFromDisk(ROOT_CANVAS_KEY);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(sync().conflicts.size).toBe(0);
      } finally {
        useFileStore.setState({ loadProject: original });
      }
    });

    describe('a full reload whose new root fails the schema it implies', () => {
      const extending =
        'apiVersion: archcanvas/v1\nextends: app\nprojects: { app: { path: ../base } }\nnodes:\n  - id: api\n    displayName: Enriched\n';
      // `extends` dropped, but the typeless entry kept: the strict schema rejects it.
      const dropped = 'apiVersion: archcanvas/v1\nnodes:\n  - id: api\n    displayName: Enriched\n';
      let ext: InMemoryFileSystem;

      beforeEach(async () => {
        ext = new InMemoryFileSystem('Ext');
        ext.seed({ [M]: extending });
        await file().openProject(memorySource(ext));
        expect(file().project?.extends).toBe('app');
      });

      it('makes the root read-only and reloads nothing', async () => {
        useHistoryStore.getState().pushPatches(ROOT_CANVAS_KEY, [], []);
        const project = file().project;
        ext.seed({ [M]: dropped });
        await sync().applyBatch([{ path: M, content: dropped }]);
        expect(file().status).toBe('loaded');
        expect(file().project).toBe(project);
        expect(sync().readOnly.get(ROOT_CANVAS_KEY)).toMatchObject({ code: 'file-invalid', file: M });
        expect(useHistoryStore.getState().undoStack).toHaveLength(1);
      });

      it('with unsaved edits, is read-only rather than a full-reload conflict', async () => {
        file().markDirty(ROOT_CANVAS_KEY);
        ext.seed({ [M]: dropped });
        await sync().applyBatch([{ path: M, content: dropped }]);
        expect(sync().conflicts.size).toBe(0);
        expect(sync().readOnly.has(ROOT_CANVAS_KEY)).toBe(true);
        expect(file().status).toBe('loaded');
      });

      it('a fixed root then reloads the whole project', async () => {
        ext.seed({ [M]: dropped });
        await sync().applyBatch([{ path: M, content: dropped }]);
        const fixed = 'apiVersion: archcanvas/v1\nproject:\n  name: Plain\nnodes:\n  - id: api\n    type: compute/service\n';
        ext.seed({ [M]: fixed });
        await sync().applyBatch([{ path: M, content: fixed }]);
        expect(file().status).toBe('loaded');
        expect(file().project?.extends).toBeUndefined();
        expect(sync().readOnly.size).toBe(0);
      });
    });

    it('a subsystem file broken at open loads once fixed on disk', async () => {
      fs.seed({ [S]: 'nodes: [' });
      await file().openProject(memorySource(fs));
      expect(errors()).toContainEqual(expect.objectContaining({ code: 'file-unparseable', file: S }));
      expect(sync().watchedPaths().has(S)).toBe(true);
      fs.seed({ [S]: svcYaml() });
      await sync().applyBatch([await change(S)]);
      expect(file().project!.canvases.has('svc-api')).toBe(true);
      expect(errors().some((e) => e.file === S)).toBe(false);
    });

    it('a subsystem file missing at open loads once it appears', async () => {
      const bare = new InMemoryFileSystem('Test');
      bare.seed({ [M]: mainWith() });
      await file().openProject(memorySource(bare));
      expect(errors()).toContainEqual(expect.objectContaining({ code: 'ref-load-failed', target: S }));
      bare.seed({ [S]: svcYaml() });
      await sync().applyBatch([{ path: S, content: await bare.readFile(S) }]);
      expect(file().project!.canvases.has('svc-api')).toBe(true);
      expect(errors().some((e) => e.target === S)).toBe(false);
    });

    it('a batch read from another filesystem applies nothing', async () => {
      const old = fs;
      const current = new InMemoryFileSystem('Test');
      current.seed({ [M]: mainWith(), [S]: svcYaml() });
      await file().openProject(memorySource(current));
      old.seed({ [M]: mainWith({ id: 'stale', type: 'data/cache' }) });
      await sync().applyBatch([await change(M)], old);
      expect(nodeIds(ROOT_CANVAS_KEY)).not.toContain('stale');
      expect(useHistoryStore.getState().undoStack).toHaveLength(0);
      expect(sync().conflicts.size).toBe(0);
    });

    it('a batch whose project changed mid-load applies nothing', async () => {
      fs.seed({ [M]: mainWith(cacheRef), [C]: cacheYaml() });
      const main = await change(M);
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const read = fs.readFile.bind(fs);
      vi.spyOn(fs, 'readFile').mockImplementation(async (p: string) => {
        if (p === C) await gate;
        return read(p);
      });
      const running = sync().applyBatch([main]);
      useFileStore.setState({ fs: new InMemoryFileSystem('Other') });
      release();
      await running;
      expect(file().project!.canvases.has('cache')).toBe(false);
    });
  });
});
