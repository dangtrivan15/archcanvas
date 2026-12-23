import { describe, it, expect, beforeEach } from 'vitest';
import { defaultSession } from '@/session/bridge';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import type { Point } from '@/core/frames/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { usePlacementStore } from '@/store/placementStore';
import { getCombined } from '@/store/combinedCanvas';

enablePatches();

const ROOT = ROOT_CANVAS_KEY;
const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const P = (...e: [string, Point][]) => new Map(e);

const svc = (id: string, x: number, y: number, add?: true) => ({ id, type: 'compute/service', position: { x, y }, ...(add && { add }) });
const OWN = c({ nodes: [{ id: 'dmz', type: 'zone/network', trust: 'dmz', contains: ['web', 'api'] },
  { id: 'ops', type: 'zone/vendor', position: { x: 600, y: 0 } }, svc('web', 0, 0), svc('api', 200, 0), { id: 'cache', type: 'data/cache' }] });
const BASE = c({ nodes: [{ id: 'dmz', type: 'zone/network', trust: 'dmz', contains: ['web', 'legacy'] },
  svc('web', 0, 0), { id: 'db', type: 'data/database', position: { x: 0, y: 200 } }] });
const PATCH = c({ nodes: [{ id: 'dmz', description: 'edge', contains: { append: ['api'] } },
  svc('api', 300, 0, true), svc('worker', 300, 200, true), svc('legacy', 300, 400, true), { id: 'vendor', type: 'zone/vendor', add: true }] });

/** A project holding `own` as its root; it extends a base only when `base` is given (and ready). */
function open(own: Canvas, base?: Canvas) {
  const loaded = { filePath: 'archcanvas/main.yaml', data: own };
  useFileStore.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT, loaded]]),
      byFile: new Map([['archcanvas/main.yaml', loaded]]),
      errors: [],
      ...(base && { extends: 'core' }),
    } as never,
    dirtyCanvases: new Set(),
  });
  useBaseStore.setState(base
    ? { status: 'ready', baseName: 'core', canvases: new Map([[ROOT, base]]), version: 1 }
    : { status: 'idle', baseName: undefined, canvases: new Map(), version: 1 } as never);
}

const data = () => useFileStore.getState().getCanvas(ROOT)!.data;
const nodeOf = (id: string) => data().nodes!.find((n) => n.id === id) as Record<string, unknown>;
const undoDepth = () => useHistoryStore.getState().undoStack.length;
const set = useGraphStore.getState().setMembership;

describe('setMembership', () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.setState({ results: new Map(), displayed: new Map() });
  });

  it('own file: membership, positions and pins are one undo step', () => {
    open(OWN);
    usePlacementStore.setState({ displayed: new Map([[ROOT, new Map([['cache', { x: 400, y: 300 }]])]]) });
    const before = data();

    const r = set(ROOT, [{ nodeId: 'api', from: 'dmz', to: 'ops' }], P(['api', { x: 700, y: 40 }], ['web', { x: 0, y: 120 }]));

    expect(r.ok).toBe(true);
    expect(nodeOf('dmz').contains).toEqual(['web']);
    expect(nodeOf('ops').contains).toEqual(['api']);
    expect(nodeOf('api').position).toEqual({ x: 700, y: 40 });
    expect(nodeOf('web').position).toEqual({ x: 0, y: 120 });
    expect(nodeOf('cache').position).toEqual({ x: 400, y: 300 });
    expect(undoDepth()).toBe(1);

    const after = data();
    useHistoryStore.getState().undo();
    expect(data()).toEqual(before);
    useHistoryStore.getState().redo();
    expect(data()).toEqual(after);
  });

  it('own file: the whole move is one undo step inside a caller batch', () => {
    open(OWN);
    const before = data();
    const hs = useHistoryStore.getState();
    hs.beginBatch();
    set(ROOT, [{ nodeId: 'api', from: 'dmz', to: 'ops' }], P(['api', { x: 700, y: 40 }]));
    useGraphStore.getState().updateNode(ROOT, 'cache', { displayName: 'Cache' });
    hs.commitBatch();
    expect(undoDepth()).toBe(1);
    hs.undo();
    expect(data()).toEqual(before);
  });

  it('own file: a zone keeps an empty list, and an append never duplicates', () => {
    open(OWN);
    set(ROOT, [{ nodeId: 'web', from: 'dmz' }, { nodeId: 'api', from: 'dmz', to: 'ops' }, { nodeId: 'api', to: 'ops' }], P());
    expect(nodeOf('dmz').contains).toEqual([]);
    expect(nodeOf('ops').contains).toEqual(['api']);
  });

  it('own file: nothing to write returns ok and writes nothing', () => {
    open(OWN);
    const before = data();
    expect(set(ROOT, [{ nodeId: 'web', to: 'dmz' }], P()).ok).toBe(true);
    expect(data()).toBe(before);
    expect(undoDepth()).toBe(0);
  });

  it('patch: adding to a base zone extends its append list', () => {
    open(PATCH, BASE);
    const r = set(ROOT, [{ nodeId: 'worker', to: 'dmz' }], P(['worker', { x: 40, y: 60 }]));
    expect(r.ok).toBe(true);
    expect(nodeOf('dmz')).toEqual({ id: 'dmz', description: 'edge', contains: { append: ['api', 'worker'] } });
    expect(nodeOf('worker').position).toEqual({ x: 40, y: 60 });
    const dmz = getCombined(defaultSession(), ROOT)!.canvas.nodes!.find((n) => n.id === 'dmz') as { contains?: string[] };
    expect(dmz.contains).toEqual(['web', 'legacy', 'api', 'worker']);
  });

  it('patch: moving an appended node to an own zone edits both entries; one undo restores the patch', () => {
    open(PATCH, BASE);
    const before = data();
    const r = set(ROOT, [{ nodeId: 'api', from: 'dmz', to: 'vendor' }], P(['api', { x: 600, y: 0 }]));
    expect(r.ok).toBe(true);
    expect(nodeOf('dmz')).toEqual({ id: 'dmz', description: 'edge' });
    expect(nodeOf('vendor').contains).toEqual(['api']);
    expect(undoDepth()).toBe(1);
    useHistoryStore.getState().undo();
    expect(data()).toEqual(before);
  });

  it.each([
    ['base node', [{ nodeId: 'web', from: 'dmz' }], P(), 'BASE_NODE_POSITION', 'web'],
    ['base node among the positions', [{ nodeId: 'worker', to: 'dmz' }], P(['db', { x: 9, y: 9 }]), 'BASE_NODE_POSITION', 'db'],
    ['missing zone after a valid change', [{ nodeId: 'worker', to: 'dmz' }, { nodeId: 'api', to: 'ghost' }], P(), 'NODE_NOT_FOUND', 'ghost'],
    ['member the base lists', [{ nodeId: 'legacy', from: 'dmz' }], P(), 'BASE_CONTAINS_REPLACE', 'dmz'],
  ] as const)('patch refusal, %s: nothing is written', (_name, changes, positions, code, id) => {
    open(PATCH, BASE);
    const before = data();
    const r = set(ROOT, changes, positions);
    expect(r).toEqual({ ok: false, error: { code, nodeId: id } });
    expect(data()).toBe(before);
    expect(undoDepth()).toBe(0);
  });

  it('patch refusal before the base is ready: nothing is written', () => {
    open(PATCH, BASE);
    useBaseStore.setState({ status: 'loading', canvases: new Map() });
    const before = data();
    expect(set(ROOT, [{ nodeId: 'worker', to: 'dmz' }], P())).toEqual({ ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId: 'dmz' } });
    expect(data()).toBe(before);
    expect(undoDepth()).toBe(0);
  });
});
