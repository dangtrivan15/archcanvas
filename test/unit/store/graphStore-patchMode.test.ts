import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import { parse } from 'yaml';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useGraphStore } from '@/store/graphStore';
import { usePlacementStore } from '@/store/placementStore';
import { useCanvasStore } from '@/store/canvasStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { isPatchCanvas } from '@/storage/patchCanvases';
import type { Node } from '@/types';
import { memorySource } from '@/platform/projectSource';

enablePatches();

// An extending project as the app opens it: its own files only, unresolved.
// `svc` patches a base subsystem; `extra` is a subsystem this project adds (a full canvas).
const EXTENDING = {
  'archcanvas/main.yaml': [
    'apiVersion: archcanvas/v1',
    'extends: app',
    'projects: { app: { path: ../base } }',
    'nodes:',
    '  - { id: api, description: enriched }',
    '  - { id: svc, ref: svc-patch.yaml }',
    '  - { id: extra, ref: extra.yaml, add: true }',
    '',
  ].join('\n'),
  'archcanvas/svc-patch.yaml': 'apiVersion: v1\nnodes:\n  - { id: inner, description: enriched }\n',
  'archcanvas/extra.yaml': 'apiVersion: v1\nid: extra\ntype: compute/service\nnodes:\n  - { id: x, type: compute/service }\n  - { id: deep, ref: deep.yaml }\n',
  'archcanvas/deep.yaml': 'apiVersion: v1\nid: deep\ntype: compute/service\n',
};

const PLAIN = {
  'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject: { name: P }\nnodes:\n  - { id: api, type: compute/service }\n',
};

async function open(files: Record<string, string>) {
  useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
  const fs = new InMemoryFileSystem('p');
  fs.seed(files);
  await useFileStore.getState().openProject(memorySource(fs));
  await useRegistryStore.getState().initialize();
  expect(useFileStore.getState().status).toBe('loaded');
  return fs;
}

const data = (canvasId: string) => useFileStore.getState().getCanvas(canvasId)!.data;
const nodeOf = (canvasId: string, id: string) => data(canvasId).nodes!.find((n) => n.id === id) as Node & { add?: boolean };

describe('isPatchCanvas', () => {
  it('the root and a base subsystem patch are patches; an added subsystem and what it holds are not', async () => {
    await open(EXTENDING);
    const project = useFileStore.getState().project!;
    expect(isPatchCanvas(project, ROOT_CANVAS_KEY)).toBe(true);
    expect(isPatchCanvas(project, 'svc')).toBe(true);
    expect(isPatchCanvas(project, 'extra')).toBe(false);
    expect(isPatchCanvas(project, 'deep')).toBe(false);
    expect(isPatchCanvas(project, 'missing')).toBe(false);
  });

  it('nothing is a patch in a project without extends', async () => {
    await open(PLAIN);
    expect(isPatchCanvas(useFileStore.getState().project!, ROOT_CANVAS_KEY)).toBe(false);
  });
});

describe('graphStore in patch mode stamps add: true on what the user creates', () => {
  beforeEach(async () => {
    await open(EXTENDING);
  });

  it('addNode in the root patch and in a base subsystem patch', () => {
    expect(useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'new', type: 'compute/service' }).ok).toBe(true);
    expect(nodeOf(ROOT_CANVAS_KEY, 'new').add).toBe(true);
    expect(useGraphStore.getState().addNode('svc', { id: 'new2', type: 'compute/service' }).ok).toBe(true);
    expect(nodeOf('svc', 'new2').add).toBe(true);
  });

  it('addEdge', () => {
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'n1', type: 'compute/service' });
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'n2', type: 'compute/service' });
    expect(useGraphStore.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'n1' }, to: { node: 'n2' } }).ok).toBe(true);
    expect(data(ROOT_CANVAS_KEY).edges!.at(-1)).toEqual({ from: { node: 'n1' }, to: { node: 'n2' }, add: true });
  });

  it('addEntity', () => {
    expect(useGraphStore.getState().addEntity(ROOT_CANVAS_KEY, { name: 'Invoice' }).ok).toBe(true);
    expect(data(ROOT_CANVAS_KEY).entities!.at(-1)).toEqual({ name: 'Invoice', add: true });
  });

  it("createSubsystem stamps the ref node, and the new subsystem's own canvas is a full canvas", () => {
    const r = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'orders', type: 'compute/service' });
    expect(r.ok).toBe(true);
    expect(nodeOf(ROOT_CANVAS_KEY, 'orders')).toEqual({ id: 'orders', ref: 'orders.yaml', add: true });
    expect(isPatchCanvas(useFileStore.getState().project!, 'orders')).toBe(false);
    useGraphStore.getState().addNode('orders', { id: 'w', type: 'compute/worker' });
    expect(nodeOf('orders', 'w')).not.toHaveProperty('add');
  });

  it('nothing is stamped inside an added subsystem, and a stray add is dropped there', () => {
    useGraphStore.getState().addNode('extra', { id: 'y', type: 'compute/service' });
    expect(nodeOf('extra', 'y')).not.toHaveProperty('add');
    useGraphStore.getState().addNode('extra', { id: 'z', type: 'compute/service', add: true });
    expect(nodeOf('extra', 'z')).not.toHaveProperty('add');
    useGraphStore.getState().addEntity('extra', { name: 'Thing' });
    expect(data('extra').entities!.at(-1)).toEqual({ name: 'Thing' });
  });

  it('a created node is saved with add: true', async () => {
    const fs = useFileStore.getState().fs!;
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'saved', type: 'compute/service' });
    await useFileStore.getState().save();
    const saved = parse(await fs.readFile('archcanvas/main.yaml'));
    expect(saved.nodes.find((n: { id: string }) => n.id === 'saved')).toMatchObject({ add: true });
  });
});

describe('graphStore without extends writes no add', () => {
  it('addNode, addEdge, addEntity and createSubsystem', async () => {
    await open(PLAIN);
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'b', type: 'compute/service' });
    useGraphStore.getState().addEdge(ROOT_CANVAS_KEY, { from: { node: 'api' }, to: { node: 'b' } });
    useGraphStore.getState().addEntity(ROOT_CANVAS_KEY, { name: 'Order' });
    useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'orders', type: 'compute/service' });
    const root = data(ROOT_CANVAS_KEY);
    for (const item of [...root.nodes!, ...root.edges!, ...root.entities!]) expect(item).not.toHaveProperty('add');
  });
});

describe('patch canvases never pin entries that enrich a base node', () => {
  it('updateNodePosition pins the add: true entry only', async () => {
    await open(EXTENDING);
    useGraphStore.getState().addNode(ROOT_CANVAS_KEY, { id: 'third', type: 'compute/service' });
    usePlacementStore.setState({
      results: new Map(),
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([
        ['api', { x: 1, y: 1 }], ['third', { x: 2, y: 2 }], ['extra', { x: 3, y: 3 }],
      ])]]),
    });
    useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'third', { x: 9, y: 9 });
    expect(nodeOf(ROOT_CANVAS_KEY, 'api').position).toBeUndefined();
    expect(nodeOf(ROOT_CANVAS_KEY, 'extra').position).toEqual({ x: 3, y: 3 });
    expect(nodeOf(ROOT_CANVAS_KEY, 'third').position).toEqual({ x: 9, y: 9 });
  });

  it('an explicit drag of the enrichment is refused: the base owns its position (1A)', async () => {
    await open(EXTENDING);
    expect(useGraphStore.getState().updateNodePosition(ROOT_CANVAS_KEY, 'api', { x: 4, y: 4 })).toEqual({
      ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: 'api' },
    });
    expect(nodeOf(ROOT_CANVAS_KEY, 'api').position).toBeUndefined();
  });

  it('duplicating an enrichment entry does not fill its position from the drawn one', async () => {
    await open(EXTENDING);
    usePlacementStore.setState({
      results: new Map(),
      displayed: new Map([[ROOT_CANVAS_KEY, new Map([['api', { x: 1, y: 1 }]])]]),
    });
    useCanvasStore.getState().selectNodes(['api']);
    await useCanvasStore.getState().duplicateSelection(ROOT_CANVAS_KEY);
    const nodes = data(ROOT_CANVAS_KEY).nodes!;
    expect(nodes.length).toBeGreaterThan(3);
    expect(nodes.every((n) => n.position === undefined)).toBe(true);
  });
});
