import { describe, it, expect } from 'vitest';
import type { Node as RFNode } from '@xyflow/react';
import type { Canvas } from '@/types';
import type { Box, FrameModel, FrameZone, Size } from '@/core/frames/types';
import { EMPTY_FRAME, FRAME_PADDING, FRAME_LABEL_BAND } from '@/core/frames/geometry';
import { diffCanvas } from '@/core/diff/engine';
import type { CanvasNodeData } from '@/components/canvas/types';
import {
  mapCanvasNodes,
  mapRemovedNodes,
  layoutFrames,
  placeFrames,
  isMeasuredNode,
  keepUnchangedNodes,
  FRAME_NODE_TYPE,
} from '@/components/canvas/mapCanvasData';

const z = (id: string, members: string[], more: Partial<FrameZone> = {}): FrameZone => ({
  id, displayName: id, members, depth: 0, setsTrust: false, ...more,
});
const MODEL: FrameModel = {
  frames: new Map([
    ['apps', z('apps', ['api'], { parent: 'cluster', depth: 1 })],
    ['cluster', z('cluster', ['apps', 'db'], { setsTrust: true, trust: 'internal' })],
    ['vendor', z('vendor', [])],
  ]),
  order: ['apps', 'cluster', 'vendor'],
  memberOf: new Map([['api', ['apps']], ['apps', ['cluster']], ['db', ['cluster']]]),
  conflicts: new Set(),
};
// Zones without positions (ignored while they have members); vendor at (900,0); api (100,100); db (400,100);
// stray (300,120) and base-svc (320,140) inside cluster, unlisted; neighbor (580,100), 16px right of cluster.
const CANVAS: Canvas = {
  nodes: [
    { id: 'apps', type: 'zone/namespace', contains: ['api'] },
    { id: 'cluster', type: 'zone/cluster', trust: 'internal', contains: ['apps', 'db'] },
    { id: 'vendor', type: 'zone/vendor', position: { x: 900, y: 0 } },
    { id: 'api', type: 'compute/service', position: { x: 100, y: 100 } },
    { id: 'db', type: 'data/database', position: { x: 400, y: 100 } },
    { id: 'stray', type: 'compute/service', position: { x: 300, y: 120 } },
    { id: 'base-svc', type: 'compute/service', position: { x: 320, y: 140 } },
    { id: 'neighbor', type: 'compute/service', position: { x: 580, y: 100 } },
  ],
} as Canvas;
const S = { width: 140, height: 60 };
const FIXED = new Set(['base-svc']);
const LIVE = ['api', 'db', 'stray', 'base-svc', 'neighbor'];

// `null` for no model: an `undefined` argument would take the default.
const base = (frames: FrameModel | null = MODEL, fixedNodeIds?: ReadonlySet<string>) =>
  mapCanvasNodes({ canvas: CANVAS, resolve: () => undefined, canvasesRef: undefined, frames: frames ?? undefined, fixedNodeIds });
const sizesWith = (over: Record<string, Size> = {}, drop: string[] = []): Map<string, Size> => {
  const m = new Map(LIVE.map((id) => [id, S] as [string, Size]));
  for (const [id, s] of Object.entries(over)) m.set(id, s);
  for (const id of drop) m.delete(id);
  return m;
};
const byId = (nodes: RFNode<CanvasNodeData>[], id: string) => nodes.find((n) => n.id === id)!;
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

describe('mapCanvasNodes with a frame model', () => {
  it('maps frame zones to hidden, click-through archZoneFrame nodes beneath everything, dragged by their label', () => {
    const nodes = base();
    expect(byId(nodes, 'cluster')).toMatchObject({
      type: 'archZoneFrame',
      zIndex: -2000,
      hidden: true,
      dragHandle: '.zone-frame-label',
      style: { pointerEvents: 'none' },
      data: { frame: { setsTrust: true, trust: 'internal' } },
    });
    for (const n of nodes.filter((x) => x.type === FRAME_NODE_TYPE)) {
      expect(n.dragHandle, n.id).toBe('.zone-frame-label');
      // Left to the canvas's tool: the pan tool drags nothing.
      expect(n.draggable, n.id).toBeUndefined();
      expect(n.data.frame!.locked, n.id).toBeUndefined();
    }
    const apps = byId(nodes, 'apps');
    expect(apps.type).toBe(FRAME_NODE_TYPE);
    expect(apps.zIndex).toBe(-1999);
    expect(apps.data.frame!.setsTrust).toBe(false);
    expect(apps.data.frame!.trust).toBeUndefined();
    expect(byId(nodes, 'api').type).toBe('archNode');
  });

  it('a frame with a base member at any depth is locked: not draggable, and marked so', () => {
    const nodes = base(MODEL, new Set(['api']));
    for (const id of ['cluster', 'apps']) {
      expect(byId(nodes, id).draggable, id).toBe(false);
      expect(byId(nodes, id).data.frame!.locked, id).toBe(true);
    }
    expect(byId(nodes, 'vendor').draggable).toBeUndefined();
    expect(byId(nodes, 'api').draggable).toBe(false);
  });

  it("a base zone is locked whatever its members: all this project's own, or none", () => {
    const nodes = base(MODEL, new Set(['cluster', 'vendor']));
    // Its membership is the base's: a drop into another frame could only be refused.
    for (const id of ['cluster', 'vendor']) {
      expect(byId(nodes, id).draggable, id).toBe(false);
      expect(byId(nodes, id).data.frame!.locked, id).toBe(true);
    }
    // A zone of this project's inside it is not.
    expect(byId(nodes, 'apps').draggable).toBeUndefined();
    expect(byId(nodes, 'apps').data.frame!.locked).toBeUndefined();
  });

  it('a zone with members and no position is drawn as its frame while placement runs', () => {
    const model: FrameModel = {
      frames: new Map([['z', z('z', ['a'])], ['empty', z('empty', [])]]),
      order: ['z', 'empty'],
      memberOf: new Map([['a', ['z']]]),
      conflicts: new Set(),
    };
    const canvas = {
      nodes: [
        { id: 'z', type: 'zone/network', contains: ['a'] },
        { id: 'empty', type: 'zone/network' },
        { id: 'a', type: 'compute/service', position: { x: 0, y: 0 } },
        { id: 'waiting', type: 'compute/service' },
      ],
    } as Canvas;
    const nodes = mapCanvasNodes({ canvas, resolve: () => undefined, canvasesRef: undefined, frames: model, placed: new Map() });
    expect(byId(nodes, 'z')).toMatchObject({ type: FRAME_NODE_TYPE, hidden: true });
    // Its frame comes from its members, never from a placement. An empty zone is placed like any node, so it waits.
    expect(nodes.map((n) => n.id)).toEqual(['z', 'a']);
  });

  it('without a frame model, zones render as nodes as today', () => {
    const cluster = byId(base(null), 'cluster');
    expect(cluster.type).toBe('archNode');
    expect(cluster.data.frame).toBeUndefined();
    expect(cluster.hidden).toBeUndefined();
  });
});

describe('layoutFrames', () => {
  it('encloses member boxes, nested first, and puts an empty zone at its own spot', () => {
    const layout = layoutFrames(MODEL, base(), sizesWith(), FIXED)!;
    expect(layout.rects.get('apps')).toEqual({ x: 76, y: 64, width: 188, height: 120 });
    expect(layout.rects.get('cluster')).toEqual({ x: 52, y: 28, width: 512, height: 180 });
    expect(layout.rects.get('vendor')).toEqual({ x: 900, y: 0, ...EMPTY_FRAME });
  });

  it('an unmeasured member counts at the node minimum', () => {
    const layout = layoutFrames(MODEL, base(), sizesWith({}, ['db']), FIXED)!;
    expect(layout.rects.get('cluster')!.width).toBe(492);
  });

  it('lays nothing out before the canvas has a recorded size, unless it holds only frames', () => {
    expect(layoutFrames(MODEL, base(), undefined, FIXED)).toBeUndefined();
    const onlyVendor = base().filter((n) => n.id === 'vendor');
    const layout = layoutFrames(MODEL, onlyVendor, undefined)!;
    expect([...layout.rects]).toEqual([['vendor', { x: 900, y: 0, ...EMPTY_FRAME }]]);
  });

  it('pushes a non-member out on screen, never a base node or a zone with members', () => {
    const layout = layoutFrames(MODEL, base(), sizesWith(), FIXED)!;
    const spot = layout.pushed.get('stray');
    expect(spot).toBeDefined();
    const box = { ...spot!, ...S };
    for (const rect of layout.rects.values()) expect(overlaps(box, rect)).toBe(false);
    for (const id of ['base-svc', 'cluster', 'apps', 'api', 'db']) expect(layout.pushed.has(id)).toBe(false);
  });

  it('a member that grows grows its frames and pushes a non-member the frame now covers', () => {
    const before = layoutFrames(MODEL, base(), sizesWith(), FIXED)!;
    expect(before.pushed.has('neighbor')).toBe(false);

    const after = layoutFrames(MODEL, base(), sizesWith({ api: { width: 500, height: 60 } }), FIXED)!;
    const cluster = after.rects.get('cluster')!;
    expect(cluster.width).toBe(596);
    const spot = after.pushed.get('neighbor');
    expect(spot).toBeDefined();
    expect(overlaps({ ...spot!, ...S }, cluster)).toBe(false);
  });
});

describe('placeFrames', () => {
  it('placeFrames gives frames their rectangle and pushed nodes their spot; others keep their object', () => {
    const b = base();
    const layout = layoutFrames(MODEL, b, sizesWith(), FIXED)!;
    const placed = placeFrames(b, layout);
    expect(byId(placed, 'cluster')).toMatchObject({
      hidden: false,
      position: { x: 52, y: 28 },
      width: 512,
      height: 180,
      data: { frame: { width: 512, height: 180 } },
    });
    expect(byId(placed, 'stray').position).toEqual(layout.pushed.get('stray'));
    for (const id of ['api', 'db', 'base-svc', 'neighbor']) expect(byId(placed, id)).toBe(byId(b, id));
  });

  it('a size update replaces only frames and pushed nodes', () => {
    const b = base();
    const first = placeFrames(b, layoutFrames(MODEL, b, sizesWith(), FIXED));
    // 250 wide keeps apps (right edge 374) clear of db at x 400, which is cluster's member, not apps'.
    const grown = layoutFrames(MODEL, b, sizesWith({ api: { width: 250, height: 60 } }), FIXED)!;
    const second = placeFrames(b, grown);
    for (const id of ['api', 'db', 'base-svc', 'neighbor']) expect(byId(second, id)).toBe(byId(first, id));
    for (const n of second) {
      if (n.type !== FRAME_NODE_TYPE && !grown.pushed.has(n.id)) expect(n).toBe(byId(b, n.id));
    }
    expect(byId(second, 'apps')).not.toBe(byId(first, 'apps'));
    expect(byId(second, 'apps').width).toBe(298);
    expect(placeFrames(b, undefined)).toBe(b);
  });

  it('a re-layout keeps each frame and pushed object whose rectangle or spot is unchanged', () => {
    const b = base();
    const firstLayout = layoutFrames(MODEL, b, sizesWith(), FIXED)!;
    const first = placeFrames(b, firstLayout);
    // Apps grows to the right; Cluster already reaches past it (db), so its rectangle is the same.
    const grown = layoutFrames(MODEL, b, sizesWith({ api: { width: 250, height: 60 } }), FIXED)!;
    expect(grown.rects.get('cluster')).toEqual(firstLayout.rects.get('cluster'));
    expect(grown.pushed.get('stray')).toEqual(firstLayout.pushed.get('stray'));
    const second = placeFrames(b, grown);
    // ReactFlow keeps its own copy (a drag position, `measured`, the selection) only of an unchanged object.
    expect(byId(second, 'cluster')).toBe(byId(first, 'cluster'));
    expect(byId(second, 'vendor')).toBe(byId(first, 'vendor'));
    expect(byId(second, 'stray')).toBe(byId(first, 'stray'));
    expect(byId(second, 'apps')).not.toBe(byId(first, 'apps'));
  });
});

describe('node identity helpers', () => {
  it('isMeasuredNode: live nodes only', () => {
    const b = base();
    expect(isMeasuredNode(byId(b, 'api'))).toBe(true);
    expect(isMeasuredNode(byId(b, 'cluster'))).toBe(false);
    const ghost = { ...byId(b, 'api'), id: '__ghost__x', type: 'archGhostNode' };
    expect(isMeasuredNode(ghost)).toBe(false);
    const removed = { ...byId(b, 'api'), data: { ...byId(b, 'api').data, diffStatus: 'removed' as const } };
    expect(isMeasuredNode(removed)).toBe(false);
  });

  it('keepUnchangedNodes keeps the local object while the store object is unchanged', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const b2 = { id: 'b' };
    const c = { id: 'c' };
    const localA = { id: 'a', measured: { width: 1, height: 1 } };
    const out = keepUnchangedNodes([a, b], [a, b2, c], [localA, b]);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(localA);
    expect(out[1]).toBe(b2);
    expect(out[2]).toBe(c);

    const local = [localA, b];
    expect(keepUnchangedNodes([a, b], [a, b], local)).toBe(local);
  });
});

describe('frames in the diff overlay', () => {
  const makeCanvas = (partial: Partial<Canvas> = {}): Canvas => ({ project: { name: 'Test' }, nodes: [], edges: [], ...partial }) as Canvas;
  const baseNodes = (contains: unknown = ['api', 'db']) => [
    { id: 'edge', type: 'zone/network', displayName: 'Edge', trust: 'internal', contains, position: { x: 0, y: 0 } },
    { id: 'api', type: 'compute/service', position: { x: 100, y: 100 } },
    { id: 'db', type: 'data/database', position: { x: 300, y: 100 } },
  ];
  const baseC = makeCanvas({ trustLevels: ['internal'], nodes: baseNodes() } as any);
  const current = makeCanvas({ trustLevels: ['internal'], nodes: [{ id: 'api', type: 'compute/service', position: { x: 100, y: 100 } }] } as any);
  const sizes = new Map([['api', { width: 160, height: 60 }]]);
  const ghostsOf = (b: Canvas, c: Canvas, drawFrames?: boolean) =>
    mapRemovedNodes({ diff: diffCanvas(b, c, 'test'), baseCanvas: b, resolve: () => undefined, drawFrames, sizes });

  it('a removed zone becomes one ghost frame around its base members, beneath live frames', () => {
    const ghosts = ghostsOf(baseC, current, true);
    expect(ghosts.map((g) => [g.id, g.type])).toEqual([['edge', 'archZoneFrame'], ['db', 'archNode']]);
    const frame = ghosts[0];
    expect(frame).toMatchObject({
      position: { x: 100 - FRAME_PADDING, y: 100 - FRAME_LABEL_BAND },
      width: 320 + 2 * FRAME_PADDING,
      height: 60 + FRAME_LABEL_BAND + FRAME_PADDING,
      zIndex: -3000, selectable: false, draggable: false, connectable: false, style: { pointerEvents: 'none' },
      data: { diffStatus: 'removed', isRef: false, frame: { setsTrust: true, trust: 'internal', width: 368, height: 120, ghost: true } },
    });
    expect(frame.zIndex).toBeLessThan(-2000);
  });

  it('a removed zone with no members is an empty ghost frame at its base position', () => {
    const b = makeCanvas({ nodes: [{ id: 'vendor', type: 'zone/vendor', displayName: 'Vendor', position: { x: 400, y: 50 } }] } as any);
    const ghosts = ghostsOf(b, makeCanvas(), true);
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0]).toMatchObject({
      type: 'archZoneFrame', position: { x: 400, y: 50 }, width: EMPTY_FRAME.width, height: EMPTY_FRAME.height,
      data: { frame: { setsTrust: false, ghost: true } },
    });
  });

  it('without frames on the live canvas a removed zone stays an ordinary ghost', () => {
    const edge = ghostsOf(baseC, current).find((g) => g.id === 'edge')!;
    expect(edge).toMatchObject({ type: 'archNode', zIndex: -1 });
  });

  it('a base that writes contains as { append } draws no ghost frames', () => {
    const b = makeCanvas({ trustLevels: ['internal'], nodes: baseNodes({ append: ['api', 'db'] }) } as any);
    expect(ghostsOf(b, current, true).find((g) => g.id === 'edge')!.type).toBe('archNode');
  });

  it('a modified zone keeps its frame and carries the status', () => {
    const cur = makeCanvas({ trustLevels: ['internal'], nodes: baseNodes(['api']) } as any);
    const model: FrameModel = {
      frames: new Map([['edge', z('edge', ['api'], { setsTrust: true, trust: 'internal' })]]),
      order: ['edge'], memberOf: new Map([['api', ['edge']]]), conflicts: new Set(),
    };
    const nodes = mapCanvasNodes({
      canvas: cur, resolve: () => undefined, canvasesRef: undefined, frames: model,
      diff: diffCanvas(baseC, cur, 'test'),
    });
    expect(byId(nodes, 'edge')).toMatchObject({ type: 'archZoneFrame', data: { diffStatus: 'modified' } });
  });
});
