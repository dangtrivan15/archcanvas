import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Node as RFNode } from '@xyflow/react';
import type { CanvasEdgeData, CanvasNodeData } from '@/components/canvas/types';
import { useCanvasInteractions } from '@/components/canvas/hooks/useCanvasInteractions';
import { MULTI_SELECT_KEYS, isMultiSelectClick, multiSelectKeyFor } from '@/components/canvas/multiSelect';
import { edgeRefKey } from '@/core/graph/engine';
import { createTestSession, wrapperFor } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type Mods = { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean };
const click = (mods: Mods = {}) => ({ shiftKey: false, metaKey: false, ctrlKey: false, ...mods }) as React.MouseEvent;

describe('multiSelectKeyFor', () => {
  it('is Meta on a Mac and Control anywhere else, read from the user agent as ReactFlow reads it', () => {
    expect(multiSelectKeyFor(MAC)).toBe('Meta');
    expect(multiSelectKeyFor(WINDOWS)).toBe('Control');
    expect(multiSelectKeyFor(LINUX)).toBe('Control');
    expect(multiSelectKeyFor(undefined)).toBe('Control');
  });
});

describe('isMultiSelectClick', () => {
  it("adds on Shift or the platform's key, and on no other", () => {
    expect(isMultiSelectClick(click({ shiftKey: true }), 'Meta')).toBe(true);
    expect(isMultiSelectClick(click({ metaKey: true }), 'Meta')).toBe(true);
    expect(isMultiSelectClick(click({ ctrlKey: true }), 'Meta')).toBe(false);
    expect(isMultiSelectClick(click({ shiftKey: true }), 'Control')).toBe(true);
    expect(isMultiSelectClick(click({ ctrlKey: true }), 'Control')).toBe(true);
    expect(isMultiSelectClick(click({ metaKey: true }), 'Control')).toBe(false);
    expect(isMultiSelectClick(click(), 'Meta')).toBe(false);
  });

  it("gives ReactFlow the same keys: the platform's and Shift", () => {
    expect(MULTI_SELECT_KEYS).toEqual([multiSelectKeyFor(navigator.userAgent), 'Shift']);
  });
});

// The app and ReactFlow each act on a click, so they must agree on which clicks add.
describe('useCanvasInteractions: which clicks add to the selection', () => {
  const onMac = MULTI_SELECT_KEYS[0] === 'Meta';
  const PLATFORM: Mods = onMac ? { metaKey: true } : { ctrlKey: true };
  const OTHER: Mods = onMac ? { ctrlKey: true } : { metaKey: true };
  const node = (id: string) => ({ id, position: { x: 0, y: 0 }, data: {} }) as RFNode<CanvasNodeData>;
  const edge = (from: string, to: string) => ({ data: { edge: { from: { node: from }, to: { node: to } } } as CanvasEdgeData });
  const nodes = () => [...session.canvas.getState().selectedNodeIds];
  const edges = () => [...session.canvas.getState().selectedEdgeKeys];

  beforeEach(() => session.canvas.getState().clearSelection());

  for (const [name, mods] of [['a Shift-click', { shiftKey: true }], ["a click with the platform's key", PLATFORM]] as const) {
    it(`${name} adds a node, and takes it out again`, () => {
      const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(session) });
      result.current.onNodeClick(click(), node('b'));
      result.current.onNodeClick(click(mods), node('c'));
      expect(nodes()).toEqual(['b', 'c']);
      result.current.onNodeClick(click(mods), node('c'));
      expect(nodes()).toEqual(['b']);
    });

    it(`${name} adds an edge`, () => {
      const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(session) });
      result.current.onEdgeClick(click(), edge('a', 'b'));
      result.current.onEdgeClick(click(mods), edge('b', 'c'));
      expect(edges()).toEqual([edgeRefKey({ from: { node: 'a' }, to: { node: 'b' } }), edgeRefKey({ from: { node: 'b' }, to: { node: 'c' } })]);
    });
  }

  it("a click with the other platform's key selects the node alone, as ReactFlow does", () => {
    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(session) });
    result.current.onNodeClick(click(), node('b'));
    result.current.onNodeClick(click(OTHER), node('c'));
    expect(nodes()).toEqual(['c']);
  });

  it("a click with the other platform's key selects the edge alone", () => {
    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(session) });
    result.current.onEdgeClick(click(), edge('a', 'b'));
    result.current.onEdgeClick(click(OTHER), edge('b', 'c'));
    expect(edges()).toEqual([edgeRefKey({ from: { node: 'b' }, to: { node: 'c' } })]);
  });
});
