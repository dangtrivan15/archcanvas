import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas, Node } from '@/types';
import type { Box, Point } from '@/core/frames/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useBaseStore } from '@/store/baseStore';
import { useFileStore } from '@/store/fileStore';
import { useHistoryStore } from '@/store/historyStore';
import { usePlacementStore } from '@/store/placementStore';
import { getFrameModel } from '@/store/frameModel';
import { useCanvasStore } from '@/store/canvasStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import {
  commitDrop,
  commitMoves,
  createInFrames,
  describeChanges,
  displayedBoxes,
  dropOutcome,
  viewportToShow,
} from '@/store/frameWrites';
import { useGraphStore } from '@/store/graphStore';
import { writeRefusalText } from '@/store/writeRefusal';
import { useNodeSizeStore } from '@/store/nodeSizeStore';
import { useZoneDialogStore } from '@/store/zoneDialogStore';

import { createSession, type Session } from '@/session';
import { defaultSession } from '@/session/bridge';

enablePatches();

const sess = (): Session => defaultSession();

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
const model = () => getFrameModel(defaultSession(), ROOT)!;

describe('commitMoves', () => {
  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.getState().reset();
    useZoneDialogStore.getState().dismiss();
  });

  it('a move that makes a frame cover a non-member pushes it out in the same undo step', () => {
    open(A());
    expect(commitMoves(sess(), ROOT, P(['svc', { x: 300, y: 0 }])).ok).toBe(true);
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

    expect(commitMoves(sess(), ROOT, P(['mover', { x: 150, y: 0 }]), [{ nodeId: 'mover', to: 'vendor' }]).ok).toBe(true);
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
    expect(commitMoves(sess(), ROOT, P(['vendor', { x: 50, y: 50 }], ['svc', { x: 10, y: 0 }])).ok).toBe(true);
    expect(nodeOf('vendor')!.position).toBeUndefined();
    expect(pos('svc')).toEqual({ x: 10, y: 0 });
  });

  it('with no moves it still pushes what a frame covers', () => {
    open(A({ x: 100, y: 0 }));
    expect(commitMoves(sess(), ROOT, new Map()).ok).toBe(true);
    expectClear('other', { x: -24, y: -36, width: 168, height: 112 });
    expect(undoDepth()).toBe(1);
  });

  it('with nothing to write it writes nothing and makes no history', () => {
    open(A());
    const before = data();
    const r = commitMoves(sess(), ROOT, new Map());
    expect(r).toMatchObject({ ok: true, data: before, patches: [], inversePatches: [] });
    expect(undoDepth()).toBe(0);
    expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
  });

  it('writes screen-only pushes with the move, never over a spot the move sets', () => {
    const pushedHere = () => usePlacementStore.getState().pushed.get(ROOT)?.size ?? 0;

    open(A({ x: 100, y: 0 }));
    usePlacementStore.getState().setPushed(ROOT, P(['other', { x: 160, y: 0 }]));
    expect(commitMoves(sess(), ROOT, P(['svc', { x: 0, y: 10 }])).ok).toBe(true);
    expect(pos('other')).toEqual({ x: 160, y: 0 });
    expect(pushedHere()).toBe(0);
    expect(undoDepth()).toBe(1);

    useHistoryStore.getState().clear();
    open(A({ x: 100, y: 0 }));
    usePlacementStore.getState().setPushed(ROOT, P(['other', { x: 160, y: 0 }]));
    expect(commitMoves(sess(), ROOT, P(['svc', { x: 0, y: 10 }], ['other', { x: 500, y: 300 }])).ok).toBe(true);
    expect(pos('other')).toEqual({ x: 500, y: 300 });
    expect(pushedHere()).toBe(0);

    // A spot the pushes after the move would not choose themselves: it is the one on screen that is saved.
    useHistoryStore.getState().clear();
    open(A({ x: 100, y: 0 }));
    usePlacementStore.getState().setPushed(ROOT, P(['other', { x: 0, y: 100 }]));
    expect(commitMoves(sess(), ROOT, P(['svc', { x: 0, y: 10 }])).ok).toBe(true);
    expect(pos('other')).toEqual({ x: 0, y: 100 });
  });

  it('a refused move writes nothing and keeps the screen-only pushes', () => {
    open(A({ x: 100, y: 0 }));
    const pushed = P(['other', { x: 160, y: 0 }]);
    usePlacementStore.getState().setPushed(ROOT, pushed);
    const before = data();
    const r = commitMoves(sess(), ROOT, P(['svc', { x: 0, y: 10 }]), [{ nodeId: 'svc', from: 'vendor', to: 'nowhere' }]);
    expect(r.ok).toBe(false);
    expect(data()).toBe(before);
    expect(undoDepth()).toBe(0);
    expect(usePlacementStore.getState().pushed.get(ROOT)).toEqual(pushed);
  });

  it("a Move that empties a zone writes the zone at its frame's old corner, in the same undo step", () => {
    const out = P(['web', { x: 380, y: 0 }], ['web2', { x: 380, y: 160 }]);
    const leave = [{ nodeId: 'web', from: 'public' }, { nodeId: 'web2', from: 'public' }];
    // Unmeasured, web (0,0) and web2 (0,160) make Public's frame start at (-24,-36).
    open(Z());
    expect(commitMoves(sess(), ROOT, out, leave).ok).toBe(true);
    expect(nodeOf('public')!.contains).toEqual([]);
    expect(pos('public')).toEqual({ x: -24, y: -36 });
    expect(undoDepth()).toBe(1);
    useHistoryStore.getState().undo();
    expect(nodeOf('public')!.contains).toEqual(['web', 'web2']);
    expect(nodeOf('public')).not.toHaveProperty('position');
    expect(pos('web')).toEqual({ x: 0, y: 0 });

    // A position stored before zones were frames is replaced, and Undo brings it back.
    useHistoryStore.getState().clear();
    open(c({ trustLevels: TRUST, nodes: ZONES.map((n) => (n.id === 'public' ? { ...n, position: { x: 900, y: 900 } } : n)) }));
    expect(commitMoves(sess(), ROOT, out, leave).ok).toBe(true);
    expect(pos('public')).toEqual({ x: -24, y: -36 });
    useHistoryStore.getState().undo();
    expect(pos('public')).toEqual({ x: 900, y: 900 });

    // A zone that keeps a member keeps no position.
    useHistoryStore.getState().clear();
    open(Z());
    expect(commitMoves(sess(), ROOT, P(['web', { x: 380, y: 0 }]), [leave[0]]).ok).toBe(true);
    expect(nodeOf('public')).not.toHaveProperty('position');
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
      expect(commitMoves(sess(), ROOT, P(['mine', { x: 150, y: 0 }]), [{ nodeId: 'mine', to: 'core' }]).ok).toBe(true);
      expect(nodeOf('core')).toMatchObject({ contains: { append: ['mine'] } });
      expect(pos('mine')).toEqual({ x: 150, y: 0 });
      expect(nodeOf('basesvc')).toBeUndefined();
      expect(undoDepth()).toBe(1);
    });

    it('never writes a base zone that a Move empties', () => {
      const base = c({ trustLevels: TRUST, nodes: [{ id: 'edge', type: 'zone/vendor', displayName: 'Edge' }, svc('api', 0, 0)] });
      // The entry also renames the zone, so it stays in the patch once its append list is empty.
      open(c({ nodes: [{ id: 'edge', displayName: 'Our edge', contains: { append: ['mine'] } }, svc('mine', 0, 300, { add: true })] }), base);
      expect(model().frames.get('edge')!.members).toEqual(['mine']);
      expect(commitMoves(sess(), ROOT, P(['mine', { x: 600, y: 300 }]), [{ nodeId: 'mine', from: 'edge' }]).ok).toBe(true);
      expect(model().frames.get('edge')!.members).toEqual([]);
      expect(pos('mine')).toEqual({ x: 600, y: 300 });
      expect(nodeOf('edge')).toMatchObject({ displayName: 'Our edge' });
      expect(nodeOf('edge')).not.toHaveProperty('position');
      expect(undoDepth()).toBe(1);
    });

    it('skips a base-owned position without failing the rest of the move', () => {
      open(PATCH(), BASE);
      expect(commitMoves(sess(), ROOT, P(['api', { x: 9, y: 9 }], ['mine', { x: 600, y: 300 }])).ok).toBe(true);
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
    expect(describeChanges(sess(), ROOT, model(), [{ nodeId: 'web', from: 'public', to: 'team' }])).toEqual([
      { nodeId: 'web', nodeName: 'Web', fromName: 'Public', toName: 'Team', trustBefore: 'public', trustAfter: 'internal' },
    ]);
    // A zone that sets its own trust keeps it wherever it goes.
    expect(describeChanges(sess(), ROOT, model(), [{ nodeId: 'internal', to: 'public' }])).toEqual([
      { nodeId: 'internal', nodeName: 'Internal', fromName: 'No zone', toName: 'Public', trustBefore: 'internal', trustAfter: 'internal' },
    ]);
  });

  it('"no frame" on the root is "No zone"', () => {
    open(Z());
    const [row] = describeChanges(sess(), ROOT, model(), [{ nodeId: 'web', from: 'public' }]);
    expect(row.toName).toBe('No zone');
    expect(row.trustAfter).toBeUndefined();
  });

  it('a node leaving a zone that holds it names that zone as its old one', () => {
    const operator = { id: 'operator', type: 'zone/network', displayName: 'Operator', trust: 'internal', contains: ['loose'] };
    open(Z({}, [operator]));
    expect(model().label).toBeUndefined();
    expect(describeChanges(sess(), ROOT, model(), [{ nodeId: 'loose', from: 'operator', to: 'team' }])[0]).toMatchObject({
      fromName: 'Operator',
      toName: 'Team',
      trustBefore: 'internal',
      trustAfter: 'internal',
    });
  });
});

describe('dropOutcome', () => {
  beforeEach(() => usePlacementStore.getState().reset());

  it("a dragged frame takes every member along by its own move; they keep their zones", () => {
    open(Z());
    // Internal's frame is (552,-36) 216 × 496: dropped 100 lower.
    expect(dropOutcome(sess(), ROOT, model(), P(['internal', { x: 552, y: 64 }]))).toEqual({
      positions: P(['internal', { x: 552, y: 64 }], ['api', { x: 600, y: 100 }], ['db', { x: 600, y: 460 }]),
      changes: [],
      refused: false,
    });
    // A member dragged along with its frame is written where it was dropped.
    expect(dropOutcome(sess(), ROOT, model(), P(['internal', { x: 552, y: 64 }], ['api', { x: 610, y: 90 }])).positions)
      .toEqual(P(['internal', { x: 552, y: 64 }], ['api', { x: 610, y: 90 }], ['db', { x: 600, y: 460 }]));
  });

  it('a frame dropped into another frame changes its own zone; its members follow it', () => {
    open(Z());
    // Team's frame (576,324) 168 × 112, centred on Public's.
    const out = dropOutcome(sess(), ROOT, model(), P(['team', { x: -24, y: 44 }]));
    expect(out.changes).toEqual([{ nodeId: 'team', from: 'internal', to: 'public' }]);
    expect(out.positions.get('db')).toEqual({ x: 0, y: 80 });
  });

  it('uses the rectangles from before the drop', () => {
    open(Z());
    expect(dropOutcome(sess(), ROOT, model(), P(['loose', { x: 600, y: 150 }]))).toEqual({
      positions: P(['loose', { x: 600, y: 150 }]),
      changes: [{ nodeId: 'loose', to: 'internal' }],
      refused: false,
    });
  });

  it("a frame dragged so its centre lands on its own child's old spot is an ordinary move: its members go with it", () => {
    open(Z());
    // Internal's frame (552,-36) 216 × 496 dropped 168 lower: its centre lands on Team's old centre (660,380).
    // Team travels with it, so Team's old rectangle is no target and nothing is refused.
    expect(dropOutcome(sess(), ROOT, model(), P(['internal', { x: 552, y: 132 }]))).toEqual({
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

    const { boxes, zoneOrigins } = displayedBoxes(sess(), ROOT, model());
    expect(boxes).toEqual(new Map<string, Box>([
      ['a', { x: 5, y: 5, width: 200, height: 80 }],
      ['b', { x: 0, y: 200, width: 120, height: 52 }],
      ['c', { x: 0, y: 400, width: 120, height: 52 }],
    ]));
    // A zone with members is drawn round them: its own spot is never an origin.
    expect(zoneOrigins).toEqual(P(['spare', { x: 900, y: 0 }]));
  });
});

describe('createInFrames', () => {
  const zone = { id: 'z', type: 'zone/network', displayName: 'Private', trust: 'private', contains: ['a', 'b'] };
  const at = (id: string, x: number, y: number, name = id.toUpperCase()) =>
    ({ id, type: 'compute/service', displayName: name, position: { x, y } });
  // z's frame: (-24,-36)–(444,76).
  const fixture = () => c({ trustLevels: ['public', 'private'], nodes: [zone, at('a', 0, 0), at('b', 300, 0), at('c', 510, 0)] });
  const service = (id: string, x: number, y: number) => at(id, x, y, 'Service') as unknown as Node;
  const frame: Box = { x: -24, y: -36, width: 468, height: 112 };
  const dialog = () => useZoneDialogStore.getState();

  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.getState().reset();
    useZoneDialogStore.getState().dismiss();
    useDiskSyncStore.setState({ readOnly: new Map() });
    useCanvasStore.getState().clearSelection();
    open(fixture());
  });

  it('writes only the graph and history of the session it is given', async () => {
    const other = createSession();
    const loaded = { filePath: 'archcanvas/main.yaml', data: fixture() };
    other.file.setState({
      project: {
        root: loaded,
        canvases: new Map([[ROOT, loaded]]),
        byFile: new Map([['archcanvas/main.yaml', loaded]]),
        errors: [],
      } as never,
      dirtyCanvases: new Set(),
    });
    const ids = (session: Session) => session.file.getState().getCanvas(ROOT)!.data.nodes!.map((n) => n.id);
    const depth = (session: Session) => session.history.getState().undoStack.length;
    const before = { nodes: ids(sess()), depth: depth(sess()) };

    await expect(createInFrames(other, ROOT, [service('n', 600, 200)], [])).resolves.toBeNull();

    expect(ids(other)).toContain('n');
    expect(depth(other)).toBe(1);
    expect(ids(sess())).toEqual(before.nodes);
    expect(depth(sess())).toBe(before.depth);
    other.dispose();
  });

  it('creates with no dialog when the centre is outside every frame', async () => {
    const p = createInFrames(sess(), ROOT, [service('n', 600, 200)], []);
    expect(dialog().pending).toBeNull();
    await expect(p).resolves.toBeNull();
    expect(nodeOf('n')).toBeDefined();
    expect(undoDepth()).toBe(1);
  });

  it('asks once before writing', async () => {
    const before = data();
    const p = createInFrames(sess(), ROOT, [service('n', 150, 0)], []);
    expect(dialog().pending).toEqual({
      kind: 'create',
      title: 'Add “Service” to Private?',
      rows: [{ nodeId: 'n', nodeName: 'Service', fromName: '', toName: 'Private', trustAfter: 'private' }],
      confirmLabel: 'Add to Private',
      declineLabel: 'Keep outside',
    });
    expect(data()).toBe(before);
    dialog().answer('decline');
    await p;
  });

  it('Add writes the node, membership and pushes as one undo step', async () => {
    // n's centre is at x 440, inside the frame; the frame grown round it reaches x 524, over c.
    const p = createInFrames(sess(), ROOT, [service('n', 380, 0)], []);
    dialog().answer('confirm');
    await expect(p).resolves.toBeNull();
    expect(nodeOf('z')!.contains).toEqual(['a', 'b', 'n']);
    expectClear('c', { x: -24, y: -36, width: 548, height: 112 });
    expect(undoDepth()).toBe(1);

    useHistoryStore.getState().undo();
    expect(nodeOf('n')).toBeUndefined();
    expect(nodeOf('z')!.contains).toEqual(['a', 'b']);
    expect(pos('c')).toEqual({ x: 510, y: 0 });
  });

  it('Keep outside creates it outside every frame, selected, one undo step', async () => {
    const p = createInFrames(sess(), ROOT, [service('n', 150, 0)], []);
    dialog().answer('decline');
    await expect(p).resolves.toBeNull();
    expect(nodeOf('z')!.contains).toEqual(['a', 'b']);
    expectClear('n', frame);
    expect(useCanvasStore.getState().selectedNodeIds).toEqual(new Set(['n']));
    expect(undoDepth()).toBe(1);

    useHistoryStore.getState().undo();
    expect(nodeOf('n')).toBeUndefined();
  });

  it('a pasted zone keeps its pasted members; only the zone is asked about', async () => {
    const copy = { id: 'z2', type: 'zone/network', displayName: 'Copy', contains: ['a2', 'b2'] } as unknown as Node;
    const p = createInFrames(sess(), ROOT, [copy, at('a2', 30, 30), at('b2', 330, 30), at('d2', 900, 900)] as Node[], []);
    expect(dialog().pending!.rows.map((r) => r.nodeId)).toEqual(['z2']);
    dialog().answer('confirm');
    await expect(p).resolves.toBeNull();
    expect(nodeOf('z')!.contains).toEqual(['a', 'b', 'z2']);
    expect(nodeOf('z2')!.contains).toEqual(['a2', 'b2']);
  });

  it('Keep outside on a copy pasted over its original moves only the copy, members and all', async () => {
    const copy = { id: 'z2', type: 'zone/network', displayName: 'Copy', contains: ['a2', 'b2'] } as unknown as Node;
    const p = createInFrames(sess(), ROOT, [copy, at('a2', 30, 30), at('b2', 330, 30)] as Node[], []);
    dialog().answer('decline');
    await expect(p).resolves.toBeNull();
    for (const [id, x, y] of [['a', 0, 0], ['b', 300, 0], ['c', 510, 0]] as const) expect(pos(id)).toEqual({ x, y });
    const a2 = pos('a2')!;
    expect(a2).not.toEqual({ x: 30, y: 30 });
    expect(pos('b2')).toEqual({ x: a2.x + 300, y: a2.y });
    // The copy's frame, round its members, is clear of the original's.
    expect(overlaps({ x: a2.x - 24, y: a2.y - 36, width: 468, height: 112 }, frame)).toBe(false);
    expect(nodeOf('z2')!.contains).toEqual(['a2', 'b2']);
  });

  it('a dismissed create dialog writes nothing', async () => {
    const before = data();
    const p = createInFrames(sess(), ROOT, [service('n', 150, 0)], []);
    dialog().dismiss();
    await expect(p).resolves.toBeNull();
    expect(data()).toBe(before);
    expect(undoDepth()).toBe(0);
  });

  it('never asks on a read-only canvas', async () => {
    useDiskSyncStore.setState({ readOnly: new Map([[ROOT, {} as never]]) });
    const p = createInFrames(sess(), ROOT, [service('n', 150, 0)], []);
    expect(dialog().pending).toBeNull();
    expect(await p).toMatchObject({ ok: false, error: { code: 'CANVAS_READ_ONLY' } });
  });
});

describe('viewportToShow', () => {
  const size = { width: 800, height: 600 };

  it('needs no move while the box and its margin are in view', () => {
    expect(viewportToShow({ x: 0, y: 0, zoom: 1 }, size, { x: 100, y: 100, width: 120, height: 52 })).toBeNull();
  });

  it('moves by the least that shows the box, at the same zoom', () => {
    expect(viewportToShow({ x: 0, y: 0, zoom: 1 }, size, { x: 100, y: 700, width: 120, height: 52 }))
      .toEqual({ x: 0, y: -200, zoom: 1 });
    expect(viewportToShow({ x: 0, y: 0, zoom: 2 }, size, { x: -300, y: 100, width: 120, height: 52 }))
      .toEqual({ x: 648, y: 0, zoom: 2 });
  });
});

describe('the Not saved pill', () => {
  const BASE = c({
    trustLevels: TRUST,
    nodes: [
      { id: 'core', type: 'zone/network', displayName: 'Core', trust: 'internal', contains: ['api'] },
      svc('api', 0, 0),
      svc('basesvc', 280, 60),
    ],
  });
  const own = () => c({ nodes: [svc('mine', 0, 300, { add: true })] });
  const err = () => useCanvasStore.getState().writeError;

  beforeEach(() => {
    useHistoryStore.getState().clear();
    usePlacementStore.getState().reset();
    useZoneDialogStore.getState().dismiss();
    useDiskSyncStore.setState({ readOnly: new Map() });
    useCanvasStore.getState().setWriteError(null);
  });

  it('maps each code to its sentence, and any other code to the engine message', () => {
    const fail = (error: object) => ({ ok: false, error }) as never;
    expect(writeRefusalText(fail({ code: 'BASE_NODE_POSITION', nodeId: 'a' }))).toBe(
      "This node comes from the base project, so it can't be moved into or out of a zone here.",
    );
    expect(writeRefusalText(fail({ code: 'BASE_CONTAINS_REPLACE', nodeId: 'a' }))).toBe(
      'This zone comes from the base project, so its members can only be added to here, not replaced.',
    );
    expect(writeRefusalText(fail({ code: 'CANVAS_READ_ONLY', canvasId: 'x' }))).toBe('This canvas is read-only.');
    expect(writeRefusalText(fail({ code: 'INVALID_CROSS_SCOPE_REF', message: 'bad ref' }))).toBe('bad ref');
    expect(writeRefusalText({ ok: true } as never)).toBeUndefined();
  });

  it('a refused Move sets the pill; the next write that goes through clears it', () => {
    open(own(), BASE);
    expect(commitDrop(sess(), ROOT, P(['api', { x: 500, y: 0 }]), [{ nodeId: 'api', from: 'core' }])).toBe(false);
    expect(err()).toMatch(/comes from the base project/);

    expect(commitDrop(sess(), ROOT, P(['mine', { x: 600, y: 300 }]))).toBe(true);
    expect(err()).toBeNull();
  });

  it('a drop that changes nothing leaves the pill alone', () => {
    open(own(), BASE);
    useCanvasStore.getState().setWriteError('kept');
    expect(commitDrop(sess(), ROOT, new Map())).toBe(false);
    expect(err()).toBe('kept');
  });

  it('a refused Add after "Add to <zone>" sets the pill, and "Keep outside" never does', async () => {
    useDiskSyncStore.setState({ readOnly: new Map() });
    open(c({ trustLevels: TRUST, nodes: [{ id: 'z', type: 'zone/network', displayName: 'Z', trust: 'internal', contains: ['a'] }, svc('a', 0, 0)] }));
    const node = (id: string) => ({ id, type: 'compute/service', displayName: 'S', position: { x: 10, y: 0 } }) as unknown as Node;
    const p = createInFrames(sess(), ROOT, [node('n1')], []);
    useZoneDialogStore.getState().answer('decline');
    await p;
    expect(err()).toBeNull();

    // The canvas turns read-only after the dialog opened: the confirmed write is refused.
    const q = createInFrames(sess(), ROOT, [node('n2')], []);
    useDiskSyncStore.setState({ readOnly: new Map([[ROOT, 'conflict']]) as never });
    useZoneDialogStore.getState().answer('confirm');
    await q;
    expect(err()).toBe('This canvas is read-only.');

    useDiskSyncStore.setState({ readOnly: new Map() });
    await createInFrames(sess(), ROOT, [{ ...node('n3'), position: { x: 900, y: 900 } }], []);
    expect(err()).toBeNull();
  });

  it('any successful write clears the pill, not only a drop or create', () => {
    open(own(), BASE);
    expect(commitDrop(sess(), ROOT, P(['api', { x: 500, y: 0 }]), [{ nodeId: 'api', from: 'core' }])).toBe(false);
    expect(err()).not.toBeNull();

    expect(useGraphStore.getState().updateNode(ROOT, 'mine', { displayName: 'Renamed' }).ok).toBe(true);
    expect(err()).toBeNull();
  });

  it('a create refused with no dialog, or after "Keep outside", stays silent', async () => {
    const node = (id: string) => ({ id, type: 'compute/service', displayName: 'S', position: { x: 10, y: 0 } }) as unknown as Node;
    open(c({ trustLevels: TRUST, nodes: [{ id: 'z', type: 'zone/network', displayName: 'Z', trust: 'internal', contains: ['a'] }, svc('a', 0, 0)] }));
    // No dialog: a read-only canvas refuses the create without asking.
    useDiskSyncStore.setState({ readOnly: new Map([[ROOT, 'conflict']]) as never });
    expect((await createInFrames(sess(), ROOT, [node('n0')], []))?.ok).toBe(false);
    expect(useZoneDialogStore.getState().pending).toBeNull();
    expect(err()).toBeNull();
    useDiskSyncStore.setState({ readOnly: new Map() });

    // Keep outside, then the write is refused.
    const p = createInFrames(sess(), ROOT, [node('n1')], []);
    useDiskSyncStore.setState({ readOnly: new Map([[ROOT, 'conflict']]) as never });
    useZoneDialogStore.getState().answer('decline');
    expect((await p)?.ok).toBe(false);
    expect(err()).toBeNull();
    useDiskSyncStore.setState({ readOnly: new Map() });
  });
});
