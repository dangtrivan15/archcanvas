import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Canvas } from '@/types';

type Pos = { x: number; y: number };
const pending: Array<{ resolve: (m: Map<string, Pos>) => void; reject: (e: unknown) => void }> = [];

vi.mock('@/core/layout/placement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/layout/placement')>();
  return {
    ...actual,
    placeUnpositioned: vi.fn(
      () => new Promise<Map<string, Pos>>((resolve, reject) => pending.push({ resolve, reject })),
    ),
  };
});

import { usePlacementStore } from '@/store/placementStore';
import { placementKey } from '@/core/layout/placement';

function canvas(ids: string[], positioned: string[] = []): Canvas {
  return {
    nodes: [
      ...ids.map((id) => ({ id, type: 'service' })),
      ...positioned.map((id) => ({ id, type: 'service', position: { x: 1, y: 2 } })),
    ],
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  pending.length = 0;
  usePlacementStore.setState({ results: new Map(), displayed: new Map() });
});

describe('placementStore', () => {
  it('ensure stores the result under its key', async () => {
    const input = { canvas: canvas(['a']) };
    usePlacementStore.getState().ensure('c', input);
    pending[0].resolve(new Map([['a', { x: 5, y: 6 }]]));
    await flush();
    const entry = usePlacementStore.getState().results.get('c')!;
    expect(entry.key).toBe(placementKey(input));
    expect(entry.positions.get('a')).toEqual({ x: 5, y: 6 });
  });

  it('a result for a superseded key is discarded', async () => {
    const a = { canvas: canvas(['a']) };
    const b = { canvas: canvas(['a', 'b']) };
    usePlacementStore.getState().ensure('c', a);
    usePlacementStore.getState().ensure('c', b);
    expect(pending).toHaveLength(2);
    pending[1].resolve(new Map([['a', { x: 2, y: 2 }], ['b', { x: 3, y: 3 }]]));
    await flush();
    pending[0].resolve(new Map([['a', { x: 1, y: 1 }]]));
    await flush();
    const entry = usePlacementStore.getState().results.get('c')!;
    expect(entry.key).toBe(placementKey(b));
    expect(entry.positions.size).toBe(2);
  });

  it('does not start a second run for a key already in flight or stored', async () => {
    const input = { canvas: canvas(['a']) };
    usePlacementStore.getState().ensure('c', input);
    usePlacementStore.getState().ensure('c', input);
    expect(pending).toHaveLength(1);
    pending[0].resolve(new Map([['a', { x: 0, y: 0 }]]));
    await flush();
    usePlacementStore.getState().ensure('c', input);
    expect(pending).toHaveLength(1);
  });

  it('a rejected placement falls back to the grid', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const input = { canvas: canvas(['a', 'b']) };
    usePlacementStore.getState().ensure('c', input);
    pending[0].reject(new Error('elk down'));
    await flush();
    const entry = usePlacementStore.getState().results.get('c')!;
    expect(entry.key).toBe(placementKey(input));
    expect(entry.positions.get('a')).toEqual({ x: 0, y: 0 });
    expect(entry.positions.get('b')).toEqual({ x: 280, y: 0 });
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it('ensure with an all-positioned canvas keeps results and clears displayed', () => {
    usePlacementStore.setState({
      results: new Map([['c', { key: 'k', positions: new Map() }]]),
      displayed: new Map([['c', new Map([['a', { x: 0, y: 0 }]])]]),
    });
    usePlacementStore.getState().ensure('c', { canvas: canvas([], ['a']) });
    expect(usePlacementStore.getState().results.has('c')).toBe(true);
    expect(usePlacementStore.getState().displayed.has('c')).toBe(false);
    expect(pending).toHaveLength(0);
  });

  it('pinnable returns displayed positions only for nodes without a position and never ghost ids', () => {
    usePlacementStore.getState().setDisplayed(
      'c',
      new Map([
        ['a', { x: 1, y: 1 }],
        ['p', { x: 9, y: 9 }],
        ['__ghost__g', { x: 5, y: 5 }],
        ['gone', { x: 7, y: 7 }],
      ]),
    );
    const pinned = usePlacementStore.getState().pinnable('c', canvas(['a'], ['p']));
    expect([...pinned.entries()]).toEqual([['a', { x: 1, y: 1 }]]);
  });
  it('a superseded run cannot overwrite a stored result after the input reverts', async () => {
    const k1 = { canvas: canvas(['a']) };
    const k2 = { canvas: canvas(['a', 'b']) };
    usePlacementStore.getState().ensure('c', k1);
    pending[0].resolve(new Map([['a', { x: 1, y: 1 }]]));
    await flush();

    usePlacementStore.getState().ensure('c', k2);
    usePlacementStore.getState().ensure('c', k1);
    pending[1].resolve(new Map([['a', { x: 9, y: 9 }], ['b', { x: 9, y: 9 }]]));
    await flush();

    const entry = usePlacementStore.getState().results.get('c')!;
    expect(entry.key).toBe(placementKey(k1));
    expect(entry.positions.get('a')).toEqual({ x: 1, y: 1 });
  });

  it('setDisplayed keeps the stored map when the positions are equal', () => {
    const st = usePlacementStore.getState();
    st.setDisplayed('c', new Map([['a', { x: 1, y: 2 }]]));
    const first = usePlacementStore.getState().displayed;
    st.setDisplayed('c', new Map([['a', { x: 1, y: 2 }]]));
    expect(usePlacementStore.getState().displayed).toBe(first);
    st.setDisplayed('c', new Map([['a', { x: 1, y: 3 }]]));
    expect(usePlacementStore.getState().displayed).not.toBe(first);
  });

  it('reset empties results and displayed and orphans a run in flight', async () => {
    usePlacementStore.getState().ensure('c', { canvas: canvas(['a']) });
    usePlacementStore.setState({ displayed: new Map([['c', new Map([['a', { x: 0, y: 0 }]])]]) });
    usePlacementStore.getState().reset();
    pending[0].resolve(new Map([['a', { x: 5, y: 6 }]]));
    await flush();
    expect(usePlacementStore.getState().results.size).toBe(0);
    expect(usePlacementStore.getState().displayed.size).toBe(0);
  });
});
