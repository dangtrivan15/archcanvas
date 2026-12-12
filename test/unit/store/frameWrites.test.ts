import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import type { Box, FrameModel, FrameZone, Point } from '@/core/frames/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useHistoryStore } from '@/store/historyStore';
import { usePlacementStore } from '@/store/placementStore';
import { getFrameModel } from '@/store/frameModel';
import { commitMoves, describeChanges, displayedBoxes, dropOutcome, frameMemberIds } from '@/store/frameWrites';
import { useNodeSizeStore } from '@/store/nodeSizeStore';
import { useZoneDialogStore } from '@/store/zoneDialogStore';

enablePatches();

const ROOT = ROOT_CANVAS_KEY;
const TRUST = ['public', 'internal'];
const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const P = (...e: [string, Point][]) => new Map(e);
const svc = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
  ({ id, type: 'compute/service', position: { x, y }, ...extra });

const vendor = { id: 'vendor', type: 'zone/vendor', contains: ['svc'] };
const A = (other: Point = { x: 400, y: 0 }) =>
  c({ trustLevels: TRUST, nodes: [vendor, svc('svc', 0, 0), svc('other', other.x, other.y)] });
const B = () =>
  c({
    trustLevels: TRUST,
    nodes: [vendor, svc('svc', 0, 0), svc('other', 280, 60), svc('mover', 0, 300), { id: 'loose', type: 'compute/service' }],
  });
const ZONES = [
  { id: 'public', type: 'zone/network', displayName: 'Public', trust: 'public', contains: ['web', 'web2'] },
  { id: 'internal', type: 'zone/network', displayName: 'Internal', trust: 'internal', contains: ['api', 'team'] },
  { id: 'team', type: 'zone/cluster', displayName: 'Team', contains: ['db'] },
  svc('web', 0, 0, { displayName: 'Web' }),
  svc('web2', 0, 160, { displayName: 'Web 2' }),
  svc('api', 600, 0, { displayName: 'API' }),
  { id: 'db', type: 'data/database', displayName: 'DB', position: { x: 600, y: 360 } },
  svc('loose', 0, 600, { displayName: 'Loose' }),
];
const Z = (extra: Record<string, unknown> = {}, nodes: unknown[] = []) =>
  c({ trustLevels: TRUST, ...extra, nodes: [...ZONES, ...nodes] });

/** A project holding `own` as its root; it extends a base only when `base` is given (and ready). */
function open(own: Canvas, base?: Canvas) {
  const loaded = { filePath: '.archcanvas/main.yaml', data: own };
  useFileStore.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT, loaded]]),
      byFile: new Map([['.archcanvas/main.yaml', loaded]]),
      errors: [],
      ...(base && { extends: 'core' }),
    } as never,
    dirtyCanvases: new Set(),
  });
  if (base) useBaseStore.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT, base]]), version: 1 });
  else useBaseStore.getState().reset();
}

const data = () => useFileStore.getState().getCanvas(ROOT)!.data;
const nodeOf = (id: string) => data().nodes!.find((n) => n.id === id) as Record<string, unknown> | undefined;
const pos = (id: string) => nodeOf(id)?.position as Point | undefined;
const undoDepth = () => useHistoryStore.getState().undoStack.length;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** Every box here is unmeasured, so 120 × 52. */
const expectClear = (id: string, rect: Box) => expect(overlaps({ ...pos(id)!, width: 120, height: 52 }, rect)).toBe(false);
const model = () => getFrameModel(ROOT)!;

describe('commitMoves', () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.getState().reset();
    useZoneDialogStore.getState().dismiss();
  });

  it('a move that makes a frame cover a non-member pushes it out in the same undo step', () => {
    open(A());
    expect(commitMoves(ROOT, P(['svc', { x: 300, y: 0 }])).ok).toBe(true);
    expect(pos('svc')).toEqual({ x: 300, y: 0 });
    expectClear('other', { x: 276, y: -36, width: 168, height: 112 });
    expect(undoDepth()).toBe(1);

    useHistoryStore.getState().undo();
    expect(pos('svc')).toEqual({ x: 0, y: 0 });
    expect(pos('other')).toEqual({ x: 400, y: 0 });
  });

  it('membership, positions, pushes and a pin are one undo step; Redo re-applies them exactly, with no dialog', () => {
    open(B());
    usePlacementStore.getState().setDisplayed(ROOT, P(['loose', { x: 900, y: 900 }]));
    const before = data();

    expect(commitMoves(ROOT, P(['mover', { x: 150, y: 0 }]), [{ nodeId: 'mover', to: 'vendor' }]).ok).toBe(true);
    expect(nodeOf('vendor')!.contains).toEqual(['svc', 'mover']);
    expect(pos('mover')).toEqual({ x: 150, y: 0 });
    expectClear('other', { x: -24, y: -36, width: 318, height: 112 });
    expect(pos('loose')).toEqual({ x: 900, y: 900 });
    expect(undoDepth()).toBe(1);

    const after = data();
    useHistoryStore.getState().undo();
    expect(data()).toEqual(before);
    useHistoryStore.getState().redo();
    expect(data()).toEqual(after);
    expect(useZoneDialogStore.getState().pending).toBeNull();
  });

  it("never writes a zone's own position while it has members", () => {
    open(A());
    expect(commitMoves(ROOT, P(['vendor', { x: 50, y: 50 }], ['svc', { x: 10, y: 0 }])).ok).toBe(true);
    expect(nodeOf('vendor')!.position).toBeUndefined();
    expect(pos('svc')).toEqual({ x: 10, y: 0 });
  });

  it('with no moves it still pushes what a frame covers', () => {
    open(A({ x: 100, y: 0 }));
    expect(commitMoves(ROOT, new Map()).ok).toBe(true);
    expectClear('other', { x: -24, y: -36, width: 168, height: 112 });
    expect(undoDepth()).toBe(1);
  });

  it('with nothing to write it writes nothing and makes no history', () => {
    open(A());
    const before = data();
    const r = commitMoves(ROOT, new Map());
    expect(r).toMatchObject({ ok: true, data: before, patches: [], inversePatches: [] });
    expect(undoDepth()).toBe(0);
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  });

  it('writes screen-only pushes with the move, never over a spot the move sets', () => {
    const pushedHere = () => usePlacementStore.getState().pushed.get(ROOT)?.size ?? 0;

    open(A({ x: 100, y: 0 }));
    usePlacementStore.getState().setPushed(ROOT, P(['other', { x: 160, y: 0 }]));
    expect(commitMoves(ROOT, P(['svc', { x: 0, y: 10 }])).ok).toBe(true);
    expect(pos('other')).toEqual({ x: 160, y: 0 });
    expect(pushedHere()).toBe(0);
    expect(undoDepth()).toBe(1);

    useHistoryStore.getState().clear();
    open(A({ x: 100, y: 0 }));
    usePlacementStore.getState().setPushed(ROOT, P(['other', { x: 160, y: 0 }]));
    expect(commitMoves(ROOT, P(['svc', { x: 0, y: 10 }], ['other', { x: 500, y: 300 }])).ok).toBe(true);
    expect(pos('other')).toEqual({ x: 500, y: 300 });
    expect(pushedHere()).toBe(0);

    // A spot the pushes after the move would not choose themselves: it is the one on screen that is saved.
    useHistoryStore.getState().clear();
    open(A({ x: 100, y: 0 }));
    usePlacementStore.getState().setPushed(ROOT, P(['other', { x: 0, y: 100 }]));
    expect(commitMoves(ROOT, P(['svc', { x: 0, y: 10 }])).ok).toBe(true);
    expect(pos('other')).toEqual({ x: 0, y: 100 });
  });

  it('a refused move writes nothing and keeps the screen-only pushes', () => {
    open(A({ x: 100, y: 0 }));
    const pushed = P(['other', { x: 160, y: 0 }]);
    usePlacementStore.getState().setPushed(ROOT, pushed);
    const before = data();
    const r = commitMoves(ROOT, P(['svc', { x: 0, y: 10 }]), [{ nodeId: 'svc', from: 'vendor', to: 'nowhere' }]);
    expect(r.ok).toBe(false);
    expect(data()).toBe(before);
    expect(undoDepth()).toBe(0);
    expect(usePlacementStore.getState().pushed.get(ROOT)).toEqual(pushed);
  });

  describe('in an extending project', () => {
    const BASE = c({
      trustLevels: TRUST,
      nodes: [
        { id: 'core', type: 'zone/network', displayName: 'Core', trust: 'internal', contains: ['api'] },
        svc('api', 0, 0),
        svc('basesvc', 280, 60),
      ],
    });
    const PATCH = () => c({ nodes: [svc('mine', 0, 300, { add: true })] });

    it('never writes a base node, even when a frame grows over it', () => {
      open(PATCH(), BASE);
      expect(commitMoves(ROOT, P(['mine', { x: 150, y: 0 }]), [{ nodeId: 'mine', to: 'core' }]).ok).toBe(true);
      expect(nodeOf('core')).toMatchObject({ contains: { append: ['mine'] } });
      expect(pos('mine')).toEqual({ x: 150, y: 0 });
      expect(nodeOf('basesvc')).toBeUndefined();
      expect(undoDepth()).toBe(1);
    });

    it('skips a base-owned position without failing the rest of the move', () => {
      open(PATCH(), BASE);
      expect(commitMoves(ROOT, P(['api', { x: 9, y: 9 }], ['mine', { x: 600, y: 300 }])).ok).toBe(true);
      expect(nodeOf('api')).toBeUndefined();
      expect(pos('mine')).toEqual({ x: 600, y: 300 });
      expect(undoDepth()).toBe(1);
    });
  });
});

describe('describeChanges', () => {
  beforeEach(() => usePlacementStore.getState().reset());

  it('names both zones and the effective trust before and after', () => {
    open(Z());
    expect(describeChanges(ROOT, model(), [{ nodeId: 'web', from: 'public', to: 'team' }])).toEqual([
      { nodeId: 'web', nodeName: 'Web', fromName: 'Public', toName: 'Team', trustBefore: 'public', trustAfter: 'internal' },
    ]);
    // A zone that sets its own trust keeps it wherever it goes.
    expect(describeChanges(ROOT, model(), [{ nodeId: 'internal', to: 'public' }])).toEqual([
      { nodeId: 'internal', nodeName: 'Internal', fromName: 'No zone', toName: 'Public', trustBefore: 'internal', trustAfter: 'internal' },
    ]);
  });

  it('"no frame" is the canvas label\'s zone when there is one, else "No zone"', () => {
    const operator = { id: 'operator', type: 'zone/network', displayName: 'Operator', trust: 'internal', position: { x: 1200, y: 0 } };
    open(Z({ default: 'operator' }, [operator]));
    expect(describeChanges(ROOT, model(), [{ nodeId: 'web', from: 'public' }])).toEqual([
      { nodeId: 'web', nodeName: 'Web', fromName: 'Public', toName: 'Operator', trustBefore: 'public', trustAfter: 'internal' },
    ]);

    open(Z());
    const [row] = describeChanges(ROOT, model(), [{ nodeId: 'web', from: 'public' }]);
    expect(row.toName).toBe('No zone');
    expect(row.trustAfter).toBeUndefined();
  });
});

describe('frameMemberIds', () => {
  it('lists every member at any depth, in pre-order and file order, without the zone itself', () => {
    open(Z());
    expect(frameMemberIds(model(), 'internal')).toEqual(['api', 'team', 'db']);
    expect(frameMemberIds(model(), 'team')).toEqual(['db']);
    expect(frameMemberIds(model(), 'web')).toEqual([]);
  });

  it('stops at a cycle', () => {
    const zone = (id: string, members: string[]): FrameZone => ({ id, displayName: id, members, depth: 0, setsTrust: false });
    const cyclic: FrameModel = {
      frames: new Map([['a', zone('a', ['b'])], ['b', zone('b', ['a', 'x'])]]),
      order: ['a', 'b'],
      memberOf: new Map(),
      conflicts: new Set(),
    };
    expect(frameMemberIds(cyclic, 'a')).toEqual(['b', 'x']);
  });
});

describe('dropOutcome', () => {
  beforeEach(() => usePlacementStore.getState().reset());

  it("a dragged frame takes every member along by its own move; they keep their zones", () => {
    open(Z());
    // Internal's frame is (552,-36) 216 × 496: dropped 100 lower.
    expect(dropOutcome(ROOT, model(), P(['internal', { x: 552, y: 64 }]))).toEqual({
      positions: P(['internal', { x: 552, y: 64 }], ['api', { x: 600, y: 100 }], ['db', { x: 600, y: 460 }]),
      changes: [],
      refused: false,
    });
    // A member dragged along with its frame is written where it was dropped.
    expect(dropOutcome(ROOT, model(), P(['internal', { x: 552, y: 64 }], ['api', { x: 610, y: 90 }])).positions)
      .toEqual(P(['internal', { x: 552, y: 64 }], ['api', { x: 610, y: 90 }], ['db', { x: 600, y: 460 }]));
  });

  it('a frame dropped into another frame changes its own zone; its members follow it', () => {
    open(Z());
    // Team's frame (576,324) 168 × 112, centred on Public's.
    const out = dropOutcome(ROOT, model(), P(['team', { x: -24, y: 44 }]));
    expect(out.changes).toEqual([{ nodeId: 'team', from: 'internal', to: 'public' }]);
    expect(out.positions.get('db')).toEqual({ x: 0, y: 80 });
  });

  it('uses the rectangles from before the drop', () => {
    open(Z());
    expect(dropOutcome(ROOT, model(), P(['loose', { x: 600, y: 150 }]))).toEqual({
      positions: P(['loose', { x: 600, y: 150 }]),
      changes: [{ nodeId: 'loose', to: 'internal' }],
      refused: false,
    });
  });

  it("a frame dragged so its centre lands on its own child's old spot is an ordinary move: its members go with it", () => {
    open(Z());
    // Internal's frame (552,-36) 216 × 496 dropped 168 lower: its centre lands on Team's old centre (660,380).
    // Team travels with it, so Team's old rectangle is no target and nothing is refused.
    expect(dropOutcome(ROOT, model(), P(['internal', { x: 552, y: 132 }]))).toEqual({
      positions: P(['internal', { x: 552, y: 132 }], ['api', { x: 600, y: 168 }], ['db', { x: 600, y: 528 }]),
      changes: [],
      refused: false,
    });
  });

  it('reads each node where it is drawn: a pushed spot, else its position, else its auto-placed spot', () => {
    open(c({
      nodes: [
        { id: 'zone', type: 'zone/network', contains: ['a', 'b'] },
        { id: 'spare', type: 'zone/vendor', position: { x: 800, y: 0 } },
        svc('a', 0, 0),
        { id: 'b', type: 'compute/service' },
        svc('c', 0, 400),
        { id: 'hidden', type: 'compute/service' },
      ],
    }));
    usePlacementStore.getState().setDisplayed(ROOT, P(['b', { x: 0, y: 200 }], ['c', { x: 999, y: 999 }]));
    usePlacementStore.getState().setPushed(ROOT, P(['a', { x: 5, y: 5 }], ['spare', { x: 900, y: 0 }]));
    useNodeSizeStore.getState().record(ROOT, [['a', { width: 200, height: 80 }]]);

    const { boxes, zoneOrigins } = displayedBoxes(ROOT, model());
    expect(boxes).toEqual(new Map<string, Box>([
      ['a', { x: 5, y: 5, width: 200, height: 80 }],
      ['b', { x: 0, y: 200, width: 120, height: 52 }],
      ['c', { x: 0, y: 400, width: 120, height: 52 }],
    ]));
    // A zone with members is drawn round them: its own spot is never an origin.
    expect(zoneOrigins).toEqual(P(['spare', { x: 900, y: 0 }]));
  });
});
