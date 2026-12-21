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

import { enablePatches } from 'immer';
import { usePlacementStore } from '@/store/placementStore';
import { useNodeSizeStore } from '@/store/nodeSizeStore';
import { placementKey } from '@/core/layout/placement';
import { useFileStore } from '@/store/fileStore';
import { useGraphStore } from '@/store/graphStore';
import { useHistoryStore } from '@/store/historyStore';
import { useRegistryStore } from '@/store/registryStore';
import { useDiskSyncStore } from '@/store/diskSyncStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';

enablePatches();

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
  usePlacementStore.setState({ results: new Map(), displayed: new Map(), pushed: new Map() });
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

  it('setPushed keeps the stored map when equal; an empty map drops the canvas', () => {
    const st = usePlacementStore.getState();
    st.setPushed('c', new Map([['a', { x: 1, y: 2 }]]));
    const first = usePlacementStore.getState().pushed;
    expect(first.get('c')!.get('a')).toEqual({ x: 1, y: 2 });
    st.setPushed('c', new Map([['a', { x: 1, y: 2 }]]));
    expect(usePlacementStore.getState().pushed).toBe(first);
    st.setPushed('c', new Map());
    expect(usePlacementStore.getState().pushed.has('c')).toBe(false);
    const none = usePlacementStore.getState().pushed;
    st.setPushed('c', new Map());
    expect(usePlacementStore.getState().pushed).toBe(none);
  });

  it('pinnable returns a pushed spot only where it differs from the stored position, never for ghosts', () => {
    const st = usePlacementStore.getState();
    st.setPushed('c', new Map([['p', { x: 9, y: 9 }], ['q', { x: 1, y: 2 }], ['__ghost__g', { x: 5, y: 5 }]]));
    const ghost = { id: '__ghost__g', type: 'service' };
    const nodes = { nodes: [...canvas([], ['p', 'q']).nodes!, ghost] };
    expect([...st.pinnable('c', nodes).entries()]).toEqual([['p', { x: 9, y: 9 }]]);
  });

  it('a positionless node drawn pushed pins its pushed spot, not its auto-placed one', () => {
    const st = usePlacementStore.getState();
    st.setDisplayed('c', new Map([['a', { x: 1, y: 1 }]]));
    st.setPushed('c', new Map([['a', { x: 400, y: 1 }]]));
    expect([...st.pinnable('c', canvas(['a'])).entries()]).toEqual([['a', { x: 400, y: 1 }]]);
  });

  it('reset empties pushed and the measured sizes too', () => {
    usePlacementStore.getState().setPushed('c', new Map([['a', { x: 1, y: 2 }]]));
    useNodeSizeStore.getState().record('c', [['a', { width: 140, height: 60 }]]);
    usePlacementStore.getState().reset();
    expect(usePlacementStore.getState().pushed.size).toBe(0);
    expect(useNodeSizeStore.getState().sizes.size).toBe(0);
  });
});

describe('pushed spots are written with the next position write', () => {
  const id = ROOT_CANVAS_KEY;
  const nodeOf = (nid: string) =>
    useFileStore.getState().getCanvas(id)!.data.nodes!.find((n) => n.id === nid)!;
  const undoDepth = () => useHistoryStore.getState().undoStack.length;

  beforeEach(async () => {
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    useHistoryStore.getState().clear();
    useDiskSyncStore.setState({ readOnly: new Map() });
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': serializeCanvas({
        apiVersion: 'archcanvas/v1',
        project: { name: 'Pushes' },
        nodes: [
          { id: 'a', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'b', type: 'compute/service', position: { x: 10, y: 10 } },
          { id: 'c', type: 'compute/service' },
        ],
      } as never),
    });
    await useFileStore.getState().openProject(memorySource(fs));
    await useRegistryStore.getState().initialize();
    usePlacementStore.getState().setDisplayed(id, new Map([['c', { x: 50, y: 50 }]]));
    usePlacementStore.getState().setPushed(id, new Map([['b', { x: 300, y: 10 }]]));
  });

  it('the move, the pushed spot and the pin are one undo step', () => {
    const before = undoDepth();
    useGraphStore.getState().updateNodePosition(id, 'a', { x: 5, y: 5 });
    expect(nodeOf('a').position).toMatchObject({ x: 5, y: 5 });
    expect(nodeOf('b').position).toEqual({ x: 300, y: 10 });
    expect(nodeOf('c').position).toEqual({ x: 50, y: 50 });
    expect(undoDepth()).toBe(before + 1);
    useHistoryStore.getState().undo();
    expect(nodeOf('a').position).toEqual({ x: 0, y: 0 });
    expect(nodeOf('b').position).toEqual({ x: 10, y: 10 });
    expect(nodeOf('c').position).toBeUndefined();
  });

  it('the moved node’s own pushed spot never overrides the move', () => {
    usePlacementStore.getState().setPushed(id, new Map([['a', { x: 300, y: 0 }]]));
    useGraphStore.getState().updateNodePosition(id, 'a', { x: 5, y: 5 });
    expect(nodeOf('a').position).toMatchObject({ x: 5, y: 5 });
  });

  it('a second write in the same batch never puts a node back on its pushed spot', () => {
    usePlacementStore.getState().setPushed(id, new Map([['a', { x: 300, y: 0 }], ['b', { x: 300, y: 10 }]]));
    const before = undoDepth();
    const hs = useHistoryStore.getState();
    hs.beginBatch();
    try {
      useGraphStore.getState().updateNodePosition(id, 'a', { x: 5, y: 5 });
      useGraphStore.getState().updateNodePosition(id, 'b', { x: 20, y: 20 });
    } finally {
      hs.commitBatch();
    }
    expect(nodeOf('a').position).toMatchObject({ x: 5, y: 5 });
    expect(nodeOf('b').position).toMatchObject({ x: 20, y: 20 });
    expect(usePlacementStore.getState().pushed.has(id)).toBe(false);
    expect(undoDepth()).toBe(before + 1);
  });

  it('a move with nothing to pin still drops the pushed spots before the next write in the batch', () => {
    // No displayed spot for c and only a pushed: once the move skips a's own spot, it has no pins.
    usePlacementStore.getState().setDisplayed(id, new Map());
    usePlacementStore.getState().setPushed(id, new Map([['a', { x: 300, y: 0 }]]));
    const hs = useHistoryStore.getState();
    hs.beginBatch();
    try {
      useGraphStore.getState().updateNodePosition(id, 'a', { x: 5, y: 5 });
      useGraphStore.getState().updateNodePosition(id, 'b', { x: 20, y: 20 });
    } finally {
      hs.commitBatch();
    }
    expect(nodeOf('a').position).toMatchObject({ x: 5, y: 5 });
    expect(nodeOf('b').position).toMatchObject({ x: 20, y: 20 });
    expect(usePlacementStore.getState().pushed.has(id)).toBe(false);
  });
});
