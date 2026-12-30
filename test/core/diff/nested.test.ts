import { describe, it, expect } from 'vitest';
import type { Canvas } from '@/types';
import { diffProject } from '@/core/diff/engine';
import { childCanvasIds, nestedCounts } from '@/core/diff/nested';
import { makeCanvas, makeNode, makeRefNode, makeEdge } from '../graph/helpers';

const ROOT = '__root__';
const maps = (base: Record<string, Canvas>, current: Record<string, Canvas>) => {
  const b = new Map(Object.entries(base));
  const c = new Map(Object.entries(current));
  return { b, c, counts: nestedCounts(diffProject(b, c), b, c) };
};
const tree = (bCanvas: Canvas) => ({
  [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'a' })] }),
  a: makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }),
  b: bCanvas,
});

describe('nestedCounts', () => {
  it('counts a change two levels down on every ancestor, below an unchanged root', () => {
    const base = tree(makeCanvas({ nodes: [makeNode({ id: 'n1', description: 'old' })] }));
    const current = tree(makeCanvas({ nodes: [makeNode({ id: 'n1', description: 'new' }), makeNode({ id: 'n2' })] }));
    const { counts } = maps(base, current);
    expect(counts.get('b')).toEqual({ added: 1, removed: 0, modified: 1 });
    expect(counts.get('a')).toEqual({ added: 1, removed: 0, modified: 1 });
    expect(counts.get(ROOT)).toEqual({ added: 1, removed: 0, modified: 1 });
  });

  it('counts edges together with nodes', () => {
    const nodes = [makeNode({ id: 'x' }), makeNode({ id: 'y' }), makeNode({ id: 'z' })];
    const base = tree(makeCanvas({ nodes, edges: [makeEdge({ from: { node: 'x' }, to: { node: 'y' } })] }));
    const current = tree(makeCanvas({ nodes, edges: [makeEdge({ from: { node: 'y' }, to: { node: 'z' } })] }));
    expect(maps(base, current).counts.get('a')).toEqual({ added: 1, removed: 1, modified: 0 });
  });

  it("counts an added subsystem's contents as added", () => {
    const base = { [ROOT]: makeCanvas() };
    const current = {
      [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'c' })] }),
      c: makeCanvas({
        nodes: [makeNode({ id: 'p' }), makeNode({ id: 'q' })],
        edges: [makeEdge({ from: { node: 'p' }, to: { node: 'q' } })],
      }),
    };
    const { counts } = maps(base, current);
    expect(counts.get('c')).toEqual({ added: 3, removed: 0, modified: 0 });
    expect(counts.get(ROOT)).toEqual({ added: 4, removed: 0, modified: 0 });
  });

  it("counts a removed subsystem's contents as removed", () => {
    const current = { [ROOT]: makeCanvas() };
    const base = {
      [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'c' })] }),
      c: makeCanvas({
        nodes: [makeNode({ id: 'p' }), makeNode({ id: 'q' })],
        edges: [makeEdge({ from: { node: 'p' }, to: { node: 'q' } })],
      }),
    };
    const { counts } = maps(base, current);
    expect(counts.get('c')).toEqual({ added: 0, removed: 3, modified: 0 });
    expect(counts.get(ROOT)).toEqual({ added: 0, removed: 4, modified: 0 });
  });

  it('stops on a ref cycle', () => {
    const base = {
      a: makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }),
      b: makeCanvas({ nodes: [makeRefNode({ id: 'a' })] }),
    };
    const current = {
      a: makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }),
      b: makeCanvas({ nodes: [makeRefNode({ id: 'a' }), makeNode({ id: 'n' })] }),
    };
    expect(maps(base, current).counts.get('a')).toEqual({ added: 1, removed: 0, modified: 0 });
  });

  it('skips a ref node whose canvas is in neither map', () => {
    const base = { [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'ghost' })] }) };
    const current = { [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'ghost' }), makeNode({ id: 'n' })] }) };
    const { counts } = maps(base, current);
    expect(counts.get(ROOT)).toEqual({ added: 1, removed: 0, modified: 0 });
    expect(counts.has('ghost')).toBe(false);
  });

  it('has no entry with a non-zero total for an empty diff', () => {
    const same = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' })] }));
    const { counts } = maps(same, same);
    expect([...counts.values()].every((c) => c.added + c.removed + c.modified === 0)).toBe(true);
  });

  it('never counts an entry whose status is unchanged', () => {
    const canvases = new Map([[ROOT, makeCanvas()]]);
    const diff = diffProject(canvases, canvases);
    diff.canvases.set(ROOT, {
      canvasId: ROOT,
      nodes: new Map([['n', { nodeId: 'n', status: 'unchanged', properties: [] }]]),
      edges: new Map([['e', { edgeKey: 'e', status: 'unchanged', properties: [] }]]),
      summary: { nodesAdded: 0, nodesRemoved: 0, nodesModified: 0, edgesAdded: 0, edgesRemoved: 0, edgesModified: 0 },
    });
    expect(nestedCounts(diff, canvases, canvases).has(ROOT)).toBe(false);
  });
});

describe('childCanvasIds', () => {
  it('lists current ref nodes first, then base-only ones, once each', () => {
    const base = new Map([[ROOT, makeCanvas({ nodes: [makeRefNode({ id: 'old' }), makeRefNode({ id: 'a' }), makeNode({ id: 'plain' })] })]]);
    const current = new Map([[ROOT, makeCanvas({ nodes: [makeRefNode({ id: 'a' }), makeNode({ id: 'plain' }), makeRefNode({ id: 'c' })] })]]);
    expect(childCanvasIds(base, current, ROOT)).toEqual(['a', 'c', 'old']);
    expect(childCanvasIds(base, current, 'missing')).toEqual([]);
  });
});
