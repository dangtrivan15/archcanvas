import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { PatchCanvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { isPatchCanvas } from '@/storage/patchCanvases';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore, patchFileName } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { useCanvasStore } from '@/store/canvasStore';
import { useClipboardStore } from '@/store/clipboardStore';
import { usePlacementStore } from '@/store/placementStore';
import { getCombined } from '@/store/combinedCanvas';

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;

const baseCanvases = new Map<string, Canvas>([
  [ROOT_CANVAS_KEY, c({ nodes: [{ id: 'svc', ref: 'svc.yaml' }, { id: 'api', type: 'compute/service', position: { x: 10, y: 20 } }] })],
  ['svc', c({ nodes: [{ id: 'inner', ref: 'inner.yaml' }, { id: 'w', type: 'compute/worker', args: { a: 1 } }] })],
  ['inner', c({ nodes: [{ id: 'leaf', type: 'data/cache' }] })],
]);

function open(rootPatch: Record<string, unknown> = {}) {
  const root = { filePath: '.archcanvas/main.yaml', data: c(rootPatch), doc: undefined };
  useFileStore.setState({
    project: {
      root,
      canvases: new Map([[ROOT_CANVAS_KEY, root]]),
      byFile: new Map([[root.filePath, root]]),
      errors: [],
      extends: 'core',
    } as never,
    dirtyCanvases: new Set(),
  });
  useBaseStore.setState({ status: 'ready', baseName: 'core', canvases: baseCanvases, version: 1 });
  useHistoryStore.getState().clear();
  usePlacementStore.setState({ results: new Map(), displayed: new Map() });
  useClipboardStore.setState({ payload: null } as never);
}

const own = (id: string) => useFileStore.getState().getCanvas(id);
const dirty = (id: string) => useFileStore.getState().dirtyCanvases.has(id);

describe('the first edit inside an unpatched base subsystem', () => {
  beforeEach(() => open({ nodes: [{ id: 'api', description: 'x' }] }));

  it('creates its patch file and the parent ref', () => {
    expect(own('svc')).toBeUndefined();
    const r = useGraphStore.getState().updateNode('svc', 'w', { displayName: 'Worker' });
    expect(r.ok).toBe(true);

    expect(own('svc')!.filePath).toBe('.archcanvas/svc.yaml');
    expect(own('svc')!.data).toEqual({ nodes: [{ id: 'w', displayName: 'Worker' }] });
    expect(dirty('svc')).toBe(true);
    // The parent keeps its other entries and gains the ref.
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'api', description: 'x' }, { id: 'svc', ref: 'svc.yaml' }]);
    expect(isPatchCanvas(useFileStore.getState().project!, 'svc')).toBe(true);
    expect(PatchCanvas.safeParse(own('svc')!.data).success).toBe(true);
    expect((getCombined('svc')!.canvas.nodes!.find((n) => n.id === 'w') as { displayName?: string }).displayName).toBe('Worker');
  });

  it('sets ref on an existing parent entry instead of adding one', () => {
    open({ nodes: [{ id: 'svc', description: 'mine' }] });
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'Worker' });
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'svc', description: 'mine', ref: 'svc.yaml' }]);
  });

  it('nested unpatched subsystems get patch files top down', () => {
    expect(useGraphStore.getState().updateNode('inner', 'leaf', { displayName: 'L' }).ok).toBe(true);
    expect(own('svc')!.filePath).toBe('.archcanvas/svc.yaml');
    expect(own('inner')!.filePath).toBe('.archcanvas/inner.yaml');
    expect(own('svc')!.data.nodes).toEqual([{ id: 'inner', ref: 'inner.yaml' }]);
    expect(own('inner')!.data.nodes).toEqual([{ id: 'leaf', displayName: 'L' }]);
    expect(isPatchCanvas(useFileStore.getState().project!, 'inner')).toBe(true);
  });

  it('no batch spans two canvases: each history entry belongs to one canvas', () => {
    useGraphStore.getState().updateNode('inner', 'leaf', { displayName: 'L' });
    const stack = useHistoryStore.getState().undoStack;
    expect(stack.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'svc', 'inner']);

    // Delete through the canvas store (which batches) is the same.
    useHistoryStore.getState().clear();
    useCanvasStore.getState().selectNodes(['w']);
    // 'svc' now exists, so nothing more is created.
    expect(useCanvasStore.getState().deleteSelection('svc')).toBeNull();
    expect(useHistoryStore.getState().undoStack.map((e) => e.canvasId)).toEqual(['svc']);
  });

  it('a batched delete in an unpatched subsystem creates the patch before the batch', () => {
    useCanvasStore.getState().selectNodes(['w']);
    expect(useCanvasStore.getState().deleteSelection('svc')).toBeNull();
    expect(useHistoryStore.getState().undoStack.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'svc']);
    expect(own('svc')!.data.nodes).toEqual([{ id: 'w', remove: true }]);
  });

  it('undoing the edit and then the ref step leaves the base showing and nothing dirty', () => {
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'Worker' });
    useHistoryStore.getState().undo();
    // Only the edit is undone: an empty patch plus the ref, which resolves to the base.
    expect(own('svc')!.data).toEqual({});
    expect(getCombined('svc')!.canvas).toEqual(baseCanvases.get('svc'));

    useHistoryStore.getState().undo();
    expect(own(ROOT_CANVAS_KEY)!.data.nodes!.some((n) => 'ref' in n)).toBe(false);
    // The orphan canvas stays registered, but it is not a patch: the base shows, not a blank canvas.
    expect(own('svc')).toBeDefined();
    expect(getCombined('svc')!.canvas).toEqual(baseCanvases.get('svc'));
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  });

  it('saving after both undos writes no file for the subsystem', async () => {
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'Worker' });
    useHistoryStore.getState().undo();
    useHistoryStore.getState().undo();
    const writes: string[] = [];
    const fs = { writeFile: async (path: string) => void writes.push(path) } as never;
    await useFileStore.getState().saveAll(fs);
    expect(writes).toEqual([]);
  });

  it('the registered canvas is clean until the edit itself makes it dirty', () => {
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'Worker' });
    expect(dirty('svc')).toBe(true);
    useHistoryStore.getState().undo();
    expect(dirty('svc')).toBe(false);
  });

  it.each([
    ['BASE_ARG_REMOVAL', () => useGraphStore.getState().updateNode('svc', 'w', { args: { b: 2 } })],
    ['BASE_NODE_POSITION', () => useGraphStore.getState().updateNode('svc', 'w', { position: { x: 1, y: 1 } })],
    ['DUPLICATE_NODE_ID', () => useGraphStore.getState().addNode('svc', { id: 'w', type: 'compute/worker' })],
  ])('a refused first edit (%s) leaves no canvas, no ref, no history and nothing dirty', (code, run) => {
    const before = own(ROOT_CANVAS_KEY)!.data;
    const r = run();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe(code);
    expect(own('svc')).toBeUndefined();
    expect(own(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  });

  it('does nothing for a canvas that already has a file or is not in the base', () => {
    const before = useFileStore.getState().project;
    useGraphStore.getState().updateNode(ROOT_CANVAS_KEY, 'api', { displayName: 'A' });
    expect(useFileStore.getState().project!.canvases.size).toBe(before!.canvases.size);
    expect(useGraphStore.getState().updateNode('nowhere', 'x', {}).ok).toBe(false);
    expect(useFileStore.getState().project!.canvases.has('nowhere')).toBe(false);
  });
});

describe('the name of the new patch file', () => {
  const withRef = (ref: string) =>
    useBaseStore.setState({
      canvases: new Map([
        [ROOT_CANVAS_KEY, c({ nodes: [{ id: 'svc', ref }] })],
        ['svc', baseCanvases.get('svc')!],
      ]),
    });
  const edit = () => useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' });

  beforeEach(() => open({}));

  it.each([
    ['../../evil.yaml', '.archcanvas/evil.yaml'],
    ['sub\\dir\\evil.yaml', '.archcanvas/evil.yaml'],
    ['../../.hidden', '.archcanvas/svc.yaml'],
    ['has space.yaml', '.archcanvas/svc.yaml'],
    ['..', '.archcanvas/svc.yaml'],
  ])('a base ref of %s never becomes a path outside .archcanvas (%s)', (ref, file) => {
    withRef(ref);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe(file);
    expect(own('svc')!.filePath).not.toContain('..');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'svc', ref: file.slice('.archcanvas/'.length) }]);
  });

  it('a canvas id with odd characters is sanitized in the fallback name', () => {
    expect(patchFileName('..', 'a/b c', () => false)).toBe('a_b_c.yaml');
    expect(patchFileName('..', '..', () => false)).toBe('_.yaml');
  });

  it('a file on disk with the base file name that the project never loaded gets a -2 name', () => {
    useBaseStore.setState({ ownFiles: new Set(['svc.yaml', 'svc-2.yaml']) });
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('.archcanvas/svc-3.yaml');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toContainEqual({ id: 'svc', ref: 'svc-3.yaml' });
  });

  it('another canvas of the project using the base file name gets a -2 name', () => {
    useBaseStore.setState({ ownFiles: new Set(['svc.yaml']) });
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('.archcanvas/svc-2.yaml');

    open({});
    const other = { filePath: '.archcanvas/svc.yaml', data: c({}), doc: undefined };
    useFileStore.getState().registerCanvas('other', other.filePath, other.data);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('.archcanvas/svc-2.yaml');
    expect(own('other')!.filePath).toBe('.archcanvas/svc.yaml');
  });
});

describe('copy and duplicate in a combined canvas', () => {
  beforeEach(() => open({}));

  it('duplicate of a base node creates an added copy with the full type and content', () => {
    open({ nodes: [{ id: 'api', description: 'mine' }] });
    useCanvasStore.getState().selectNodes(['api']);
    expect(useCanvasStore.getState().duplicateSelection(ROOT_CANVAS_KEY)).toBeNull();

    const added = own(ROOT_CANVAS_KEY)!.data.nodes!.filter((n) => 'add' in n && n.add === true) as unknown as Record<string, unknown>[];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ type: 'compute/service', description: 'mine', add: true, position: { x: 40, y: 50 } });
    expect(added[0].id).not.toBe('api');
    expect(getCombined(ROOT_CANVAS_KEY)!.canvas.nodes!.map((n) => n.id)).toContain(added[0].id);
  });

  it('copy then paste of a base node takes the drawn position when the base has none', () => {
    usePlacementStore.setState({ displayed: new Map([[ROOT_CANVAS_KEY, new Map([['svc', { x: 5, y: 6 }]])]]) });
    useCanvasStore.getState().selectNodes(['svc']);
    useCanvasStore.getState().copySelection(ROOT_CANVAS_KEY);
    expect(useClipboardStore.getState().payload!.nodes[0]).toMatchObject({ id: 'svc', ref: 'svc.yaml', position: { x: 5, y: 6 } });
  });

  it('pasting into an unpatched base subsystem creates its patch first', () => {
    useCanvasStore.getState().selectNodes(['w']);
    useCanvasStore.getState().copySelection('svc');
    expect(useCanvasStore.getState().pasteFromClipboard('svc')).toBeNull();
    expect(own('svc')!.data.nodes).toHaveLength(1);
    expect(useHistoryStore.getState().undoStack.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'svc']);
  });
});
