import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { defaultSession } from '@/session/bridge';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { PatchCanvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { isPatchCanvas } from '@/storage/patchCanvases';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { refusalText } from '@/components/panels/refusalText';
import { useRegistryStore } from '@/store/registryStore';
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
  const root = { filePath: 'archcanvas/main.yaml', data: c(rootPatch) };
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
  defaultSession().files.clear();
  useCanvasStore.setState({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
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

    expect(own('svc')!.filePath).toBe('archcanvas/svc.yaml');
    expect(own('svc')!.data).toEqual({ nodes: [{ id: 'w', displayName: 'Worker' }] });
    expect(dirty('svc')).toBe(true);
    // The parent keeps its other entries and gains the ref.
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'api', description: 'x' }, { id: 'svc', ref: 'svc.yaml' }]);
    expect(isPatchCanvas(useFileStore.getState().project!, 'svc')).toBe(true);
    expect(PatchCanvas.safeParse(own('svc')!.data).success).toBe(true);
    expect((getCombined(defaultSession(), 'svc')!.canvas.nodes!.find((n) => n.id === 'w') as { displayName?: string }).displayName).toBe('Worker');
  });

  it('sets ref on an existing parent entry instead of adding one', () => {
    open({ nodes: [{ id: 'svc', description: 'mine' }] });
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'Worker' });
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'svc', description: 'mine', ref: 'svc.yaml' }]);
  });

  it('nested unpatched subsystems get patch files top down', () => {
    expect(useGraphStore.getState().updateNode('inner', 'leaf', { displayName: 'L' }).ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc.yaml');
    expect(own('inner')!.filePath).toBe('archcanvas/inner.yaml');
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
    expect(getCombined(defaultSession(), 'svc')!.canvas).toEqual(baseCanvases.get('svc'));

    useHistoryStore.getState().undo();
    expect(own(ROOT_CANVAS_KEY)!.data.nodes!.some((n) => 'ref' in n)).toBe(false);
    // The orphan canvas stays registered, but it is not a patch: the base shows, not a blank canvas.
    expect(own('svc')).toBeDefined();
    expect(getCombined(defaultSession(), 'svc')!.canvas).toEqual(baseCanvases.get('svc'));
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
    ['../../evil.yaml', 'archcanvas/evil.yaml'],
    ['sub\\dir\\evil.yaml', 'archcanvas/evil.yaml'],
    ['../../.hidden', 'archcanvas/svc.yaml'],
    ['has space.yaml', 'archcanvas/svc.yaml'],
    ['..', 'archcanvas/svc.yaml'],
  ])('a base ref of %s never becomes a path outside archcanvas (%s)', (ref, file) => {
    withRef(ref);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe(file);
    expect(own('svc')!.filePath).not.toContain('..');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'svc', ref: file.slice('archcanvas/'.length) }]);
  });

  it('a canvas id with odd characters is sanitized in the fallback name', () => {
    expect(patchFileName('..', 'a/b c', () => false)).toBe('a_b_c.yaml');
    expect(patchFileName('..', '..', () => false)).toBe('_.yaml');
  });

  it('a file on disk with the base file name that the project never loaded gets a -2 name', () => {
    for (const n of ['svc.yaml', 'svc-2.yaml']) defaultSession().files.note(n);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc-3.yaml');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toContainEqual({ id: 'svc', ref: 'svc-3.yaml' });
  });

  it('another canvas of the project using the base file name gets a -2 name', () => {
    for (const n of ['svc.yaml']) defaultSession().files.note(n);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc-2.yaml');

    open({});
    const other = { filePath: 'archcanvas/svc.yaml', data: c({}) };
    useFileStore.getState().registerCanvas('other', other.filePath, other.data);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc-2.yaml');
    expect(own('other')!.filePath).toBe('archcanvas/svc.yaml');
  });
});

describe('copy and duplicate in a combined canvas', () => {
  beforeEach(() => open({}));

  it('duplicate of a base node creates an added copy with the full type and content', async () => {
    open({ nodes: [{ id: 'api', description: 'mine' }] });
    useCanvasStore.getState().selectNodes(['api']);
    expect(await useCanvasStore.getState().duplicateSelection(ROOT_CANVAS_KEY)).toBeNull();

    const added = own(ROOT_CANVAS_KEY)!.data.nodes!.filter((n) => 'add' in n && n.add === true) as unknown as Record<string, unknown>[];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ type: 'compute/service', description: 'mine', add: true, position: { x: 40, y: 50 } });
    expect(added[0].id).not.toBe('api');
    expect(getCombined(defaultSession(), ROOT_CANVAS_KEY)!.canvas.nodes!.map((n) => n.id)).toContain(added[0].id);
  });

  it('copy of a base node takes the drawn position when the base has none', () => {
    usePlacementStore.setState({ displayed: new Map([[ROOT_CANVAS_KEY, new Map([['db', { x: 5, y: 6 }]])]]) });
    useBaseStore.setState({
      canvases: new Map([...baseCanvases, [ROOT_CANVAS_KEY, c({ nodes: [{ id: 'db', type: 'data/database' }, { id: 'svc', ref: 'svc.yaml' }] })]]),
    });
    useCanvasStore.getState().selectNodes(['db']);
    useCanvasStore.getState().copySelection(ROOT_CANVAS_KEY);
    expect(useClipboardStore.getState().payload!.nodes[0]).toMatchObject({ id: 'db', type: 'data/database', position: { x: 5, y: 6 } });
  });

  it('base subsystem ref nodes are left out of copy and duplicate; nothing is written when only they are selected', async () => {
    useCanvasStore.getState().selectNodes(['svc']);
    useCanvasStore.getState().copySelection(ROOT_CANVAS_KEY);
    expect(useClipboardStore.getState().payload).toBeNull();
    expect(await useCanvasStore.getState().duplicateSelection(ROOT_CANVAS_KEY)).toBeNull();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({});

    useCanvasStore.getState().selectNodes(['svc', 'api']);
    await useCanvasStore.getState().duplicateSelection(ROOT_CANVAS_KEY);
    const added = own(ROOT_CANVAS_KEY)!.data.nodes as unknown as Record<string, unknown>[];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ type: 'compute/service', add: true });
    expect(added[0]).not.toHaveProperty('ref');
  });

  it('an added ref node is still copied', () => {
    open({ nodes: [{ id: 'mine', ref: 'mine.yaml', add: true }] });
    useCanvasStore.getState().selectNodes(['mine']);
    useCanvasStore.getState().copySelection(ROOT_CANVAS_KEY);
    expect(useClipboardStore.getState().payload!.nodes[0]).toMatchObject({ id: 'mine', ref: 'mine.yaml' });
  });

  it('edges between two copied nodes are copied with them, remapped', async () => {
    useBaseStore.setState({
      canvases: new Map([...baseCanvases, [ROOT_CANVAS_KEY, c({
        nodes: [{ id: 'a', type: 'compute/service' }, { id: 'b', type: 'data/database' }, { id: 'svc', ref: 'svc.yaml' }],
        edges: [{ from: { node: 'a' }, to: { node: 'b' } }, { from: { node: 'a' }, to: { node: '@svc/w' } }],
      })]]),
    });
    useCanvasStore.getState().selectNodes(['a', 'b', 'svc']);
    await useCanvasStore.getState().duplicateSelection(ROOT_CANVAS_KEY);
    const d = own(ROOT_CANVAS_KEY)!.data as unknown as { nodes: { id: string }[]; edges: { from: { node: string }; to: { node: string }; add?: boolean }[] };
    expect(d.nodes).toHaveLength(2);
    expect(d.edges).toHaveLength(1);
    expect(d.edges[0].add).toBe(true);
    expect([d.edges[0].from.node, d.edges[0].to.node].sort()).toEqual(d.nodes.map((n) => n.id).sort());
  });

  it('pasting into an unpatched base subsystem creates its patch first', async () => {
    useCanvasStore.getState().selectNodes(['w']);
    useCanvasStore.getState().copySelection('svc');
    expect(await useCanvasStore.getState().pasteFromClipboard('svc')).toBeNull();
    expect(own('svc')!.data.nodes).toHaveLength(1);
    expect(useHistoryStore.getState().undoStack.map((e) => e.canvasId)).toEqual([ROOT_CANVAS_KEY, 'svc']);
  });
});

const writesOf = () => {
  const writes: Record<string, string> = {};
  const fs = {
    writeFile: async (p: string, content: string) => void (writes[p] = content),
    readFile: async () => { throw new Error('nf'); },
    exists: async () => false,
  } as never;
  return { writes, fs };
};

describe('saving after a first edit is undone', () => {
  beforeEach(() => open({}));

  it('undo of the edit only: save writes the patch file and the ref, and they load again', async () => {
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' });
    useHistoryStore.getState().undo();
    const { writes, fs } = writesOf();
    await useFileStore.getState().saveAll(fs);
    expect(Object.keys(writes).sort()).toEqual(['archcanvas/main.yaml', 'archcanvas/svc.yaml']);
    expect(writes['archcanvas/main.yaml']).toContain('ref: svc.yaml');
    const { parse } = await import('yaml');
    expect(PatchCanvas.safeParse(parse(writes['archcanvas/svc.yaml']) ?? {}).success).toBe(true);
  });

  it('undo of the edit and the ref step: save writes neither', async () => {
    useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' });
    useHistoryStore.getState().undo();
    useHistoryStore.getState().undo();
    const { writes, fs } = writesOf();
    await useFileStore.getState().saveAll(fs);
    expect(writes).toEqual({});
  });

  it('nested: undo all three steps leaves the base showing everywhere and nothing dirty', () => {
    useGraphStore.getState().updateNode('inner', 'leaf', { displayName: 'L' });
    for (let i = 0; i < 3; i++) useHistoryStore.getState().undo();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(getCombined(defaultSession(), 'svc')!.canvas).toEqual(baseCanvases.get('svc'));
    expect(getCombined(defaultSession(), 'inner')!.canvas).toEqual(baseCanvases.get('inner'));
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  });

  it('nested: undo of the edit alone saves both patch files', async () => {
    useGraphStore.getState().updateNode('inner', 'leaf', { displayName: 'L' });
    useHistoryStore.getState().undo();
    const { writes, fs } = writesOf();
    await useFileStore.getState().saveAll(fs);
    expect(Object.keys(writes).sort()).toEqual(['archcanvas/inner.yaml', 'archcanvas/main.yaml', 'archcanvas/svc.yaml']);
  });
});

describe('batch ops bootstrap only when something applies', () => {
  beforeEach(() => open({}));
  const untouched = () => {
    expect(own('svc')).toBeUndefined();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  };

  it('Delete with nothing selected inside an unpatched base subsystem writes nothing', () => {
    expect(useCanvasStore.getState().deleteSelection('svc')).toBeNull();
    untouched();
  });

  it('Delete with a stale selection writes nothing', () => {
    useCanvasStore.getState().selectNodes(['gone']);
    expect(useCanvasStore.getState().deleteSelection('svc')!.ok).toBe(false);
    untouched();
  });

  it('paste with nothing copyable and duplicate with nothing selected write nothing', async () => {
    useClipboardStore.setState({ payload: { nodes: [], edges: [], sourceCanvasId: 'svc' } } as never);
    await useCanvasStore.getState().pasteFromClipboard('svc');
    expect(await useCanvasStore.getState().duplicateSelection('svc')).toBeNull();
    untouched();
  });
});

describe('a first edit never hijacks or breaks what the project already says', () => {
  it('an added subsystem the base also has an id for stays a full canvas', () => {
    open({ nodes: [{ id: 'cache', ref: 'cache.yaml', add: true }] });
    const added = { filePath: 'archcanvas/cache.yaml', data: c({ nodes: [{ id: 'mine', type: 'data/cache' }] }) };
    useFileStore.getState().registerCanvas('cache', added.filePath, added.data);
    useBaseStore.setState({ canvases: new Map([...baseCanvases, ['cache', c({ nodes: [{ id: 'b', type: 'data/cache' }] })]]) });
    useHistoryStore.getState().clear();
    const rootBefore = own(ROOT_CANVAS_KEY)!.data;

    expect(getCombined(defaultSession(), 'cache')!.canvas.nodes!.map((n) => n.id)).toEqual(['mine']);
    const r = useGraphStore.getState().updateNode('cache', 'mine', { displayName: 'M' });
    expect(r.ok).toBe(true);
    expect(own(ROOT_CANVAS_KEY)!.data).toBe(rootBefore);
    expect(own('cache')!.data.nodes).toEqual([{ id: 'mine', type: 'data/cache', displayName: 'M' }]);
    // The base's node is not on the added canvas, so there is nothing to patch there.
    expect(useGraphStore.getState().updateNode('cache', 'b', { displayName: 'B' }).ok).toBe(false);
    expect(own('cache')!.data.nodes).toEqual([{ id: 'mine', type: 'data/cache', displayName: 'M' }]);
  });

  it('a parent entry whose ref did not load refuses the edit and writes nothing', () => {
    open({ nodes: [{ id: 'svc', ref: 'my-svc.yaml' }] });
    const before = own(ROOT_CANVAS_KEY)!.data;
    const r = useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' });
    expect(r).toEqual({ ok: false, error: { code: 'PATCH_REF_UNLOADED', nodeId: 'svc', ref: 'my-svc.yaml' } });
    expect(own(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(own('svc')).toBeUndefined();
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('createSubsystem refused for its type or an existing canvas creates no patch file', () => {
    open({});
    expect(useGraphStore.getState().createSubsystem('svc', { id: 'x', type: 'no/such-type' })).toEqual({
      ok: false, error: { code: 'UNKNOWN_SUBSYSTEM_TYPE', type: 'no/such-type' },
    });
    expect(own('svc')).toBeUndefined();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });
});

describe('patch file names stay free', () => {
  beforeEach(() => open({}));
  const edit = () => useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' });

  it('a name saved this session and then unloaded is not reused', () => {
    defaultSession().files.note('archcanvas/svc.yaml');
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc-2.yaml');
  });

  it('Svc.yaml on disk blocks svc.yaml', () => {
    for (const n of ['Svc.yaml']) defaultSession().files.note(n);
    expect(edit().ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc-2.yaml');
  });
});

describe('fix round 2', () => {
  beforeEach(() => open({}));

  it('an add: true entry whose file did not load is not hijacked when the base has the same id', () => {
    open({ nodes: [{ id: 'cache', ref: 'cache.yaml', add: true }] });
    useBaseStore.setState({
      canvases: new Map([
        ...baseCanvases,
        [ROOT_CANVAS_KEY, c({ nodes: [{ id: 'svc', ref: 'svc.yaml' }, { id: 'cache', ref: 'cache.yaml' }] })],
        ['cache', c({ nodes: [{ id: 'b', type: 'data/cache' }] })],
      ]),
    });
    const before = own(ROOT_CANVAS_KEY)!.data;
    const r = useGraphStore.getState().updateNode('cache', 'b', { displayName: 'B' });
    expect(r).toEqual({ ok: false, error: { code: 'PATCH_REF_UNLOADED', nodeId: 'cache', ref: 'cache.yaml' } });
    expect(own(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(own('cache')).toBeUndefined();
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('a name an unresolved ref points at is taken', () => {
    open({ nodes: [{ id: 'other', ref: 'svc.yaml', add: true }] });
    expect(useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' }).ok).toBe(true);
    expect(own('svc')!.filePath).toBe('archcanvas/svc-2.yaml');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toContainEqual({ id: 'other', ref: 'svc.yaml', add: true });
  });

  it('createSubsystem with the id of a canvas on the bootstrap chain creates nothing', () => {
    useRegistryStore.setState({ registry: { resolve: () => ({ metadata: { displayName: 'S' } }) } } as never);
    const r = useGraphStore.getState().createSubsystem('svc', { id: 'svc', type: 'compute/service' });
    useRegistryStore.setState({ registry: null } as never);
    expect(r).toEqual({ ok: false, error: { code: 'CANVAS_ALREADY_EXISTS', canvasId: 'svc' } });
    expect(own('svc')).toBeUndefined();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  });

  it('copy of only base subsystems clears the clipboard; cut of only base subsystems deletes nothing', () => {
    useCanvasStore.getState().selectNodes(['api']);
    useCanvasStore.getState().copySelection(ROOT_CANVAS_KEY);
    expect(useClipboardStore.getState().payload).not.toBeNull();
    useCanvasStore.getState().selectNodes(['svc']);
    useCanvasStore.getState().cutSelection(ROOT_CANVAS_KEY);
    expect(useClipboardStore.getState().payload).toBeNull();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({});
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('cut of a mix deletes only what it copied', () => {
    useBaseStore.setState({
      canvases: new Map([...baseCanvases, [ROOT_CANVAS_KEY, c({ nodes: [{ id: 'svc', ref: 'svc.yaml' }, { id: 'api', type: 'compute/service' }] })]]),
    });
    useCanvasStore.getState().selectNodes(['api', 'svc']);
    useCanvasStore.getState().cutSelection(ROOT_CANVAS_KEY);
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toEqual([{ id: 'api', remove: true }]);
  });

  it('PATCH_REF_UNLOADED is explained to the user', () => {
    expect(refusalText({ ok: false, error: { code: 'PATCH_REF_UNLOADED', nodeId: 'a', ref: 'a.yaml' } })).toMatch(/patch file couldn't be loaded/);
  });
});

describe('final review', () => {
  beforeEach(() => open({}));
  const anyType = () => useRegistryStore.setState({ registry: { resolve: () => ({ metadata: { displayName: 'S' } }) } } as never);

  it('a first edit inside a subsystem this project removes is refused and writes nothing', () => {
    open({ nodes: [{ id: 'svc', remove: true }] });
    const before = own(ROOT_CANVAS_KEY)!.data;
    const r = useGraphStore.getState().updateNode('svc', 'w', { displayName: 'W' });
    expect(r).toEqual({ ok: false, error: { code: 'CANVAS_NOT_FOUND', canvasId: 'svc' } });
    expect(own(ROOT_CANVAS_KEY)!.data).toBe(before);
    expect(own('svc')).toBeUndefined();
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('the same holds two levels down', () => {
    open({ nodes: [{ id: 'svc', remove: true }] });
    expect(useGraphStore.getState().updateNode('inner', 'leaf', { displayName: 'L' }).ok).toBe(false);
    expect(own('svc')).toBeUndefined();
    expect(own('inner')).toBeUndefined();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({ nodes: [{ id: 'svc', remove: true }] });
  });

  it('createSubsystem refuses the id of a base canvas on a canvas that already has its patch', () => {
    open({ nodes: [{ id: 'api', description: 'x' }] });
    anyType();
    const r = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'inner', type: 'compute/service' });
    useRegistryStore.setState({ registry: null } as never);
    expect(r).toEqual({ ok: false, error: { code: 'CANVAS_ALREADY_EXISTS', canvasId: 'inner' } });
    expect(own('inner')).toBeUndefined();
    expect(own(ROOT_CANVAS_KEY)!.data).toEqual({ nodes: [{ id: 'api', description: 'x' }] });
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);
  });

  it('createSubsystem takes a free file name: a name some file holds gets -2', () => {
    open({ nodes: [{ id: 'api', description: 'x' }] });
    for (const n of ['main.yaml', 'Orders.yaml']) defaultSession().files.note(n);
    anyType();
    const r = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'orders', type: 'compute/service' });
    useRegistryStore.setState({ registry: null } as never);
    expect(r.ok).toBe(true);
    expect(own('orders')!.filePath).toBe('archcanvas/orders-2.yaml');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toContainEqual({ id: 'orders', ref: 'orders-2.yaml', add: true });
  });

  it('createSubsystem in a project that extends nothing avoids a loaded file and a name saved this session', () => {
    const root = { filePath: 'archcanvas/main.yaml', data: c({ nodes: [{ id: 'x', ref: 'billing.yaml' }] }) };
    const billing = { filePath: 'archcanvas/billing.yaml', data: c({ nodes: [] }) };
    useFileStore.setState({
      project: {
        root,
        canvases: new Map([[ROOT_CANVAS_KEY, root], ['x', billing]]),
        byFile: new Map([[root.filePath, root], [billing.filePath, billing]]),
        errors: [],
      } as never,
    });
    useBaseStore.getState().reset();
    defaultSession().files.note('archcanvas/audit.yaml');
    anyType();
    expect(useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'billing', type: 'compute/service' }).ok).toBe(true);
    expect(useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'audit', type: 'compute/service' }).ok).toBe(true);
    useRegistryStore.setState({ registry: null } as never);
    expect(own('billing')!.filePath).toBe('archcanvas/billing-2.yaml');
    expect(own('audit')!.filePath).toBe('archcanvas/audit-2.yaml');
    expect(own(ROOT_CANVAS_KEY)!.data.nodes).toContainEqual({ id: 'billing', ref: 'billing-2.yaml' });
  });
});


describe('a new subsystem in an extending project', () => {
  beforeEach(() => {
    open({});
    useBaseStore.setState({ baseFiles: new Set(['main.yaml', 'svc.yaml', 'inner.yaml']) });
    useRegistryStore.setState({ registry: { resolve: () => ({ metadata: { displayName: 'S' } }) } } as never);
  });
  afterEach(() => useRegistryStore.setState({ registry: null } as never));
  const make = (fileName?: string) =>
    useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'billing', type: 'compute/service', fileName });

  it('refuses a typed file name that a base canvas already uses, in any case', () => {
    for (const name of ['svc.yaml', 'SVC.yaml']) {
      const r = make(name);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('FILE_NAME_TAKEN');
    }
    expect(own('billing')).toBeUndefined();
    expect(dirty(ROOT_CANVAS_KEY)).toBe(false);
  });

  it('a derived name that a base canvas uses gets a -2 name', () => {
    useBaseStore.setState({ baseFiles: new Set(['billing.yaml']) });
    expect(make().ok).toBe(true);
    expect(own('billing')!.filePath).toBe('archcanvas/billing-2.yaml');
  });
});
