import { describe, it, expect } from 'vitest';
import type { Node as RFNode } from '@xyflow/react';
import type { CanvasNodeData } from '@/components/canvas/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { FRAME_NODE_TYPE, handlesToRemeasure, keepReactFlowState, selectionChanges, withSelection } from '@/components/canvas/mapCanvasData';

type N = RFNode<CanvasNodeData>;

const def = (name: string) => ({ metadata: { name } }) as unknown as NodeDef;
const SERVICE = def('service');
const at = { x: 0, y: 0 };
/** A node as `mapCanvasNodes` makes it: a new object on every call. `null`: its type doesn't resolve. */
const mapped = (id: string, nodeDef: NodeDef | null = SERVICE, more: Partial<N> = {}): N => ({
  id,
  type: 'archNode',
  position: at,
  data: { node: { id, type: 'compute/service' }, nodeDef: nodeDef ?? undefined, isRef: false },
  ...more,
});
/** ReactFlow's copy of `n` once it has measured (and maybe selected) it. */
const shown = (n: N, more: Partial<N> = {}): N => ({ ...n, measured: { width: 140, height: 60 }, ...more });
const NONE: ReadonlySet<string> = new Set();

describe('keepReactFlowState', () => {
  it("keeps ReactFlow's copy while the store object is unchanged, and returns the same array when nothing changed", () => {
    const a = mapped('a');
    const b = mapped('b');
    const c = mapped('c');
    const localA = shown(a);
    const local = [localA, b];
    const out = keepReactFlowState([a, b], [a, mapped('b'), c], local, NONE);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(localA);
    expect(out[2]).toBe(c);
    expect(keepReactFlowState([a, b], [a, b], local, NONE)).toBe(local);
  });

  it('gives a node mapped again the size ReactFlow measured, with the new data', () => {
    const a = mapped('a');
    const next = mapped('a', def('renamed'));
    const [out] = keepReactFlowState([a], [next], [shown(a)], NONE);
    expect(out).not.toBe(next);
    expect(out.measured).toEqual({ width: 140, height: 60 });
    expect(out.data).toBe(next.data);
    expect(out.position).toBe(next.position);
  });

  it('gives no size it has not measured yet', () => {
    const a = mapped('a');
    const next = mapped('a');
    expect(keepReactFlowState([a], [next], [a], NONE)[0]).toBe(next);
    const half = { ...a, measured: { width: 140, height: undefined } } as unknown as N;
    expect(keepReactFlowState([a], [next], [half], NONE)[0]).toBe(next);
  });

  it('gives no size to a node drawn at a size of its own, a hidden one, or one now drawn by another renderer', () => {
    const frame = mapped('z', null, { type: FRAME_NODE_TYPE, width: 300, height: 200 });
    const grown = mapped('z', null, { type: FRAME_NODE_TYPE, width: 360, height: 200 });
    expect(keepReactFlowState([frame], [grown], [shown(frame)], NONE)[0]).toBe(grown);

    const a = mapped('a');
    const hidden = mapped('a', SERVICE, { hidden: true });
    expect(keepReactFlowState([a], [hidden], [shown(a)], NONE)[0]).toBe(hidden);

    const asFrame = mapped('a', null, { type: FRAME_NODE_TYPE });
    expect(keepReactFlowState([a], [asFrame], [shown(a)], NONE)[0]).toBe(asFrame);
  });

  it('keeps a node selected while the selection store still has it, and never selects one ReactFlow had not', () => {
    const a = mapped('a');
    const b = mapped('b');
    const c = mapped('c');
    const local = [shown(a, { selected: true }), shown(b, { selected: true }), shown(c)];
    const both = new Set(['a', 'b', 'c']);
    const out = keepReactFlowState([a, b, c], [mapped('a'), mapped('b'), mapped('c')], local, both);
    expect(out.map((n) => n.selected ?? false)).toEqual([true, true, false]);

    // The store moved on (a paste selects the copies; Escape clears it): ReactFlow's old pick goes.
    const moved = keepReactFlowState([a, b, c], [mapped('a'), mapped('b'), mapped('c')], local, new Set(['b']));
    expect(moved.map((n) => n.selected ?? false)).toEqual([false, true, false]);
  });

  it('keeps the selection of a node drawn at its own size', () => {
    const frame = mapped('z', null, { type: FRAME_NODE_TYPE, width: 300, height: 200 });
    const grown = mapped('z', null, { type: FRAME_NODE_TYPE, width: 360, height: 200 });
    const [out] = keepReactFlowState([frame], [grown], [shown(frame, { selected: true })], new Set(['z']));
    expect(out.selected).toBe(true);
    expect(out.measured).toBeUndefined();
    expect(out.width).toBe(360);
  });

  it('takes nothing from a node of the same id the store did not have before', () => {
    const a = mapped('a');
    const next = mapped('a');
    expect(keepReactFlowState([], [next], [shown(a, { selected: true })], new Set(['a']))[0]).toBe(next);
  });
});

describe('handlesToRemeasure', () => {
  it('lists the nodes mapped again with another type definition that keep their size', () => {
    const a = mapped('a');
    const b = mapped('b');
    const frame = mapped('z', null, { type: FRAME_NODE_TYPE, width: 300, height: 200 });
    const prev = [a, b, frame];
    const next = [
      mapped('a', def('service v2')), // its type's definition was replaced: maybe other ports
      mapped('b'), // only its own data changed: the same ports
      mapped('z', def('zone v2'), { type: FRAME_NODE_TYPE, width: 300, height: 200 }), // ReactFlow measures a frame anew
      mapped('n', def('new')), // ReactFlow measures a new node itself
    ];
    expect(handlesToRemeasure(prev, next)).toEqual(['a']);
    expect(handlesToRemeasure(prev, prev)).toEqual([]);
  });

  it('lists a node whose type stops or starts resolving', () => {
    const known = mapped('a');
    const unknown = mapped('a', null);
    expect(handlesToRemeasure([known], [unknown])).toEqual(['a']);
    expect(handlesToRemeasure([unknown], [known])).toEqual(['a']);
  });
});

describe('withSelection', () => {
  it("gives the nodes the store's selection, as ReactFlow's own select changes on the nodes whose flag differs", () => {
    const a = shown(mapped('a'), { selected: true });
    const b = shown(mapped('b'));
    const c = shown(mapped('c'), { selected: true });
    const out = withSelection([a, b, c], new Set(['b', 'c']));
    expect(out.map((n) => n.selected ?? false)).toEqual([false, true, true]);
    // Already right: ReactFlow's own object.
    expect(out[2]).toBe(c);
    // A new object keeps the size ReactFlow measured: without one, ReactFlow hides the node again.
    expect(out[0]).not.toBe(a);
    expect(out[0].measured).toEqual(a.measured);
    expect(out[1].measured).toEqual(b.measured);
    expect(out[1].data).toBe(b.data);
  });

  it('returns the array itself when every flag already agrees, whatever the store holds that is not drawn', () => {
    const local = [shown(mapped('a'), { selected: true }), shown(mapped('b'))];
    expect(withSelection(local, new Set(['a']))).toBe(local);
    expect(withSelection(local, new Set(['a', 'elsewhere']))).toBe(local);
  });

  it('never selects a node ReactFlow does not let be selected (a ghost)', () => {
    const local = [mapped('g', null, { selectable: false })];
    expect(withSelection(local, new Set(['g']))).toBe(local);
    expect(selectionChanges(local, new Set(['g']))).toEqual([]);
  });

  it('lists one select change per node whose flag differs', () => {
    const local = [shown(mapped('a'), { selected: true }), shown(mapped('b')), shown(mapped('c'))];
    expect(selectionChanges(local, new Set(['b']))).toEqual([
      { type: 'select', id: 'a', selected: false },
      { type: 'select', id: 'b', selected: true },
    ]);
  });
});
