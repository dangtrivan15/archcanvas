import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { usePlacementStore } from '@/store/placementStore';
import { getCombined } from '@/store/combinedCanvas';
import { applyLayout } from '@/components/canvas/applyLayout';
import { isBaseOwnedEntry } from '@/storage/patchCanvases';

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const baseRoot = c({
  nodes: [
    { id: 'api', type: 'compute/service', position: { x: 0, y: 0 } },
    { id: 'db', type: 'data/database' },
  ],
});

function open(patch: Canvas) {
  const loaded = { filePath: '.archcanvas/main.yaml', data: patch, doc: undefined };
  useFileStore.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
      byFile: new Map([['.archcanvas/main.yaml', loaded]]),
      errors: [],
      extends: 'core',
    } as never,
    dirtyCanvases: new Set(),
  });
  useBaseStore.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT_CANVAS_KEY, baseRoot]]), version: 1 });
}

const patchData = () => useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
const entry = (id: string) => patchData().nodes!.find((n) => n.id === id) as { position?: unknown };

describe('graphStore on a combined canvas', () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.setState({ results: new Map(), displayed: new Map() });
  });

  it('updateNodePosition on a base node is refused and writes nothing', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'compute/service' }] }));
    const before = patchData();
    const undo = useHistoryStore.getState().undoStack.length;
    usePlacementStore.setState({ displayed: new Map([[ROOT_CANVAS_KEY, new Map([['mine', { x: 5, y: 5 }]])]]) });

    for (const id of ['api', 'db']) {
      const r = useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, id, { x: 9, y: 9 });
      expect(r).toEqual({ ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: id } });
    }
    expect(patchData()).toBe(before);
    expect(useHistoryStore.getState().undoStack.length).toBe(undo);
  });

  it('a drag of an added node pins only added nodes', () => {
    open(c({
      nodes: [
        { id: 'api', description: 'x' },
        { id: 'a1', add: true, type: 'compute/service' },
        { id: 'a2', add: true, type: 'compute/service' },
      ],
    }));
    usePlacementStore.setState({
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([
        ['api', { x: 1, y: 1 }], ['a1', { x: 2, y: 2 }], ['a2', { x: 3, y: 3 }],
      ])]]),
    });
    const r = useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'a1', { x: 40, y: 50 });
    expect(r.ok).toBe(true);
    expect(entry('a1').position).toMatchObject({ x: 40, y: 50 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 3 });
    expect(entry('api').position).toBeUndefined();
  });
});

describe('isBaseOwnedEntry with a combined canvas', () => {
  it('decides by origin, not by add', () => {
    open(c({ nodes: [{ id: 'api', description: 'x' }, { id: 'mine', add: true, type: 'compute/service' }] }));
    const project = useFileStore.getState().project!;
    const combined = getCombined(ROOT_CANVAS_KEY)!;
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'api' } as never, combined)).toBe(true);
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'mine', add: true } as never, combined)).toBe(false);
    // An entry the combined canvas does not hold falls back to the add rule.
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'zzz' } as never, combined)).toBe(true);
    expect(isBaseOwnedEntry(project, ROOT_CANVAS_KEY, { id: 'zzz', add: true } as never, combined)).toBe(false);
  });
});

describe('Auto Layout on a combined canvas', () => {
  it('writes positions for added nodes only, in one undo step', () => {
    open(c({
      nodes: [
        { id: 'api', description: 'x' },
        { id: 'a1', add: true, type: 'compute/service' },
        { id: 'a2', add: true, type: 'compute/service' },
      ],
    }));
    useHistoryStore.getState().clear();
    usePlacementStore.setState({ results: new Map(), displayed: new Map() });
    const before = useHistoryStore.getState().undoStack.length;

    // What layoutAddedNodes returns: added nodes only. A stray base id writes nothing.
    applyLayout(ROOT_CANVAS_KEY, new Map([['a1', { x: 1, y: 2 }], ['a2', { x: 3, y: 4 }], ['db', { x: 9, y: 9 }]]));

    expect(entry('a1').position).toMatchObject({ x: 1, y: 2 });
    expect(entry('a2').position).toMatchObject({ x: 3, y: 4 });
    expect(entry('api').position).toBeUndefined();
    expect(patchData().nodes!.map((n) => n.id)).toEqual(['api', 'a1', 'a2']);
    expect(useHistoryStore.getState().undoStack.length).toBe(before + 1);
    useHistoryStore.getState().undo();
    expect(entry('a1').position).toBeUndefined();
    expect(entry('a2').position).toBeUndefined();
  });
});
