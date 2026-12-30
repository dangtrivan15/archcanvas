import { describe, it, expect } from 'vitest';
import type { Canvas } from '@/types';
import { diffProject, edgeKey } from '@/core/diff/engine';
import { diffSteps, withNotes, type DiffStep, type ChangeNote } from '@/core/diff/steps';
import type { CanvasDiff, ProjectDiff } from '@/core/diff/types';
import { makeCanvas, makeNode, makeRefNode, makeEdge } from '../graph/helpers';

const ROOT = '__root__';
const edge = (from: string, to: string) => makeEdge({ from: { node: from }, to: { node: to } });
// Maps are filled in reverse, so the diff's own canvas order is not the walk order.
const run = (base: Record<string, Canvas>, current: Record<string, Canvas>) => {
  const b = new Map(Object.entries(base).reverse());
  const c = new Map(Object.entries(current).reverse());
  const diff = diffProject(b, c);
  return { b, c, diff, steps: diffSteps(diff, b, c, ROOT) };
};
const id = (s: DiffStep) => `${s.canvasId}:${s.kind === 'node' ? s.nodeId : edgeKey(s.edge)}:${s.status}`;
const ids = (steps: DiffStep[]) => steps.map(id);
const tree = (b: Canvas, a: Canvas = makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }), root?: Canvas) => ({
  [ROOT]: root ?? makeCanvas({ nodes: [makeRefNode({ id: 'a' })] }),
  a,
  b,
});

describe('diffSteps', () => {
  it('lists added, removed and modified nodes and edges', () => {
    const base = { [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'm', description: 'old' }), makeNode({ id: 'r' }), makeNode({ id: 'k' })], edges: [edge('m', 'k'), edge('r', 'k')] }) };
    const current = { [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'm', description: 'new' }), makeNode({ id: 'k' }), makeNode({ id: 'n' })], edges: [edge('m', 'k'), edge('n', 'k')] }) };
    const { steps } = run(base, current);
    expect(ids(steps)).toEqual([
      `${ROOT}:m:modified`,
      `${ROOT}:n:added`,
      `${ROOT}:r:removed`,
      `${ROOT}:${edgeKey(edge('n', 'k'))}:added`,
      `${ROOT}:${edgeKey(edge('r', 'k'))}:removed`,
    ]);
    const m = steps[0];
    expect(m).toMatchObject({ kind: 'node', subsystem: false });
    expect(m.properties.map((p) => p.key)).toEqual(['description']);
  });

  it('orders depth-first: a canvas, then its children in ref order, across three levels', () => {
    const base = tree(
      makeCanvas({ nodes: [makeNode({ id: 'n1', description: 'old' })] }),
      makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }),
      makeCanvas({ nodes: [makeNode({ id: 'r1', description: 'old' }), makeRefNode({ id: 'a' })] }),
    );
    const current = tree(
      makeCanvas({ nodes: [makeNode({ id: 'n1', description: 'new' }), makeNode({ id: 'n2' })] }),
      makeCanvas({ nodes: [makeRefNode({ id: 'b' }), makeNode({ id: 'x' })] }),
      makeCanvas({ nodes: [makeNode({ id: 'r1', description: 'new' }), makeRefNode({ id: 'a' })] }),
    );
    expect(ids(run(base, current).steps)).toEqual([`${ROOT}:r1:modified`, 'a:x:added', 'b:n1:modified', 'b:n2:added']);
  });

  it('reaches a change only deep below an unchanged root', () => {
    const base = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' })] }));
    const current = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })] }));
    const { diff, steps } = run(base, current);
    expect(diff.canvases.has(ROOT)).toBe(false);
    expect(ids(steps)).toEqual(['b:n2:added']);
  });

  it('puts removed nodes after current ones, then edges the same way', () => {
    const base = { c: makeCanvas({ nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })], edges: [edge('n1', 'n2')] }) };
    const current = { c: makeCanvas({ nodes: [makeNode({ id: 'n3' }), makeNode({ id: 'n2' })], edges: [edge('n3', 'n2')] }) };
    const b = new Map(Object.entries(base));
    const c = new Map(Object.entries(current));
    const steps = diffSteps(diffProject(b, c), b, c, 'c');
    expect(ids(steps)).toEqual([
      'c:n3:added',
      'c:n1:removed',
      `c:${edgeKey(edge('n3', 'n2'))}:added`,
      `c:${edgeKey(edge('n1', 'n2'))}:removed`,
    ]);
  });

  it('puts a removed node before its removed edges', () => {
    const base = { [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'p' }), makeNode({ id: 'q' })], edges: [edge('p', 'q')] }) };
    const current = { [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'q' })] }) };
    expect(ids(run(base, current).steps)).toEqual([`${ROOT}:p:removed`, `${ROOT}:${edgeKey(edge('p', 'q'))}:removed`]);
  });

  it('makes an added subsystem one step and skips its contents', () => {
    const base = { [ROOT]: makeCanvas() };
    const current = {
      [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'c' })] }),
      c: makeCanvas({ nodes: [makeNode({ id: 'p' }), makeNode({ id: 'q' })], edges: [edge('p', 'q')] }),
    };
    const { steps } = run(base, current);
    expect(steps).toEqual([expect.objectContaining({ kind: 'node', canvasId: ROOT, nodeId: 'c', status: 'added', subsystem: true })]);
    expect(steps).toHaveLength(1);
  });

  it('makes a removed subsystem one step and skips its contents, however deep', () => {
    const base = {
      [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'c' })] }),
      c: makeCanvas({ nodes: [makeRefNode({ id: 'd' }), makeNode({ id: 'p' })] }),
      d: makeCanvas({ nodes: [makeNode({ id: 'deep' })] }),
    };
    const current = { [ROOT]: makeCanvas() };
    const { steps } = run(base, current);
    expect(steps).toEqual([expect.objectContaining({ kind: 'node', canvasId: ROOT, nodeId: 'c', status: 'removed', subsystem: true })]);
    expect(steps).toHaveLength(1);
  });

  it('walks into a modified ref node after its own step', () => {
    const base = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' })] }), makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }), makeCanvas({ nodes: [makeRefNode({ id: 'a', codeRefs: ['old'] })] }));
    const current = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })] }), makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }), makeCanvas({ nodes: [makeRefNode({ id: 'a', codeRefs: ['new'] })] }));
    const { steps } = run(base, current);
    expect(ids(steps)).toEqual([`${ROOT}:a:modified`, 'b:n2:added']);
    expect(steps[0]).toMatchObject({ subsystem: true });
  });

  it('carries the Edge from current for added and modified, from base for removed', () => {
    const baseOld = makeEdge({ from: { node: 'x' }, to: { node: 'y' }, label: 'old' });
    const baseGone = edge('y', 'x');
    const curNew = makeEdge({ from: { node: 'x' }, to: { node: 'y' }, label: 'new' });
    const curAdded = makeEdge({ from: { node: 'x' }, to: { node: 'x' }, label: 'added' });
    const nodes = [makeNode({ id: 'x' }), makeNode({ id: 'y' })];
    const { steps } = run(
      { [ROOT]: makeCanvas({ nodes, edges: [baseOld, baseGone] }) },
      { [ROOT]: makeCanvas({ nodes, edges: [curNew, curAdded] }) },
    );
    const byStatus = Object.fromEntries(steps.map((s) => [s.status, s.kind === 'edge' ? s.edge : undefined]));
    expect(byStatus.modified).toBe(curNew);
    expect(byStatus.added).toBe(curAdded);
    expect(byStatus.removed).toBe(baseGone);
  });

  it('leaves out a changed canvas the root does not reach', () => {
    const base = {
      [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'r1' })] }),
      orphan: makeCanvas({ nodes: [makeNode({ id: 'o1' })] }),
    };
    const current = {
      [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'r1' }), makeNode({ id: 'r2' })] }),
      orphan: makeCanvas({ nodes: [makeNode({ id: 'o1' }), makeNode({ id: 'o2' })] }),
    };
    expect(ids(run(base, current).steps)).toEqual([`${ROOT}:r2:added`]);
  });

  it('walks a canvas shared by an added subsystem and a live one, whichever comes first', () => {
    const mk = (order: string[], shared: string[], withAdded: boolean) => {
      const refs = (withAdded ? order : order.filter((o) => o !== 'added')).map((o) => makeRefNode({ id: o }));
      return {
        [ROOT]: makeCanvas({ nodes: refs }),
        ...(withAdded ? { added: makeCanvas({ nodes: [makeRefNode({ id: 'shared' })] }) } : {}),
        svc: makeCanvas({ nodes: [makeRefNode({ id: 'shared' })] }),
        shared: makeCanvas({ nodes: shared.map((s) => makeNode({ id: s, description: withAdded ? 'new' : 'old' })) }),
      };
    };
    for (const order of [['added', 'svc'], ['svc', 'added']]) {
      const { steps } = run(mk(order, ['s1'], false), mk(order, ['s1'], true));
      expect(ids(steps)).toEqual([`${ROOT}:added:added`, 'shared:s1:modified']);
    }
  });

  it('makes one step for two identical edges that fold into one diff entry', () => {
    const nodes = [makeNode({ id: 'x' }), makeNode({ id: 'y' })];
    const base = { [ROOT]: makeCanvas({ nodes }) };
    const current = { [ROOT]: makeCanvas({ nodes, edges: [edge('x', 'y'), edge('x', 'y')] }) };
    expect(ids(run(base, current).steps)).toEqual([`${ROOT}:${edgeKey(edge('x', 'y'))}:added`]);
  });

  it('stops on a ref cycle', () => {
    const mk = (extra: string[]) => ({
      [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'a' })] }),
      a: makeCanvas({ nodes: [makeRefNode({ id: 'b' }), ...extra.map((e) => makeNode({ id: e }))] }),
      b: makeCanvas({ nodes: [makeRefNode({ id: 'a' })] }),
    });
    expect(ids(run(mk([]), mk(['x'])).steps)).toEqual(['a:x:added']);
  });

  it('skips a ref node whose canvas is in neither map', () => {
    const base = { [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'gone' }), makeNode({ id: 'n' })] }) };
    const current = { [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'gone' }), makeNode({ id: 'n' }), makeNode({ id: 'm' })] }) };
    expect(ids(run(base, current).steps)).toEqual([`${ROOT}:m:added`]);
  });

  it('returns no steps for an empty diff', () => {
    const t = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' })] }));
    const { b, c, diff } = run(t, t);
    expect(diff.canvases.size).toBe(0);
    expect(diffSteps(diff, b, c, ROOT)).toEqual([]);
  });

  it('never makes a step of an entry whose status is unchanged', () => {
    const t = tree(makeCanvas({ nodes: [makeNode({ id: 'n1' }), makeNode({ id: 'n2' })], edges: [edge('n1', 'n2')] }));
    const b = new Map(Object.entries(t));
    const planted: CanvasDiff = {
      canvasId: 'b',
      nodes: new Map([['n1', { nodeId: 'n1', status: 'unchanged', properties: [] }]]),
      edges: new Map([[edgeKey(edge('n1', 'n2')), { edgeKey: edgeKey(edge('n1', 'n2')), status: 'unchanged', properties: [] }]]),
      summary: { nodesAdded: 0, nodesRemoved: 0, nodesModified: 0, edgesAdded: 0, edgesRemoved: 0, edgesModified: 0 },
    };
    const diff: ProjectDiff = { canvases: new Map([['b', planted]]), addedCanvases: [], removedCanvases: [], summary: planted.summary };
    expect(diffSteps(diff, b, b, ROOT)).toEqual([]);
  });
});

describe('withNotes', () => {
  const addressOf = (s: DiffStep) => (s.kind === 'node' ? `${s.canvasId}:${s.nodeId}` : `${s.canvasId}:${edgeKey(s.edge)}`);
  const fixture = () => {
    const base = { [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'x' })] }) };
    const current = { [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'x', description: 'new' }), makeNode({ id: 'y' }), makeNode({ id: 'z' })] }) };
    return run(base, current).steps; // x modified, y added, z added
  };
  const note = (address: string, why = `why ${address}`): ChangeNote => ({ address, why });

  it("puts noted steps first, in the notes' order, each with its why", () => {
    const { steps, skipped } = withNotes(fixture(), [note(`${ROOT}:z`), note(`${ROOT}:x`)], addressOf);
    expect(steps.slice(0, 2).map((s) => [addressOf(s.step), s.why])).toEqual([
      [`${ROOT}:z`, `why ${ROOT}:z`],
      [`${ROOT}:x`, `why ${ROOT}:x`],
    ]);
    expect(skipped).toEqual([]);
  });

  it('keeps the other steps after them in their given order, with no why', () => {
    const { steps } = withNotes(fixture(), [note(`${ROOT}:y`)], addressOf);
    expect(steps.map((s) => addressOf(s.step))).toEqual([`${ROOT}:y`, `${ROOT}:x`, `${ROOT}:z`]);
    expect(steps[1]).toEqual({ step: fixture()[0] });
    expect('why' in steps[2]).toBe(false);
  });

  it('returns a note that matches no step in skipped, in input order', () => {
    const n1 = note('nope:1');
    const n2 = note('nope:2');
    const { steps, skipped } = withNotes(fixture(), [n1, note(`${ROOT}:y`), n2], addressOf);
    expect(skipped).toEqual([n1, n2]);
    expect(steps).toHaveLength(3);
  });

  it('skips a second note for an address already used', () => {
    const first = note(`${ROOT}:y`, 'first');
    const second = note(`${ROOT}:y`, 'second');
    const { steps, skipped } = withNotes(fixture(), [first, second], addressOf);
    expect(skipped).toEqual([second]);
    expect(steps.filter((s) => s.why !== undefined)).toEqual([{ step: expect.objectContaining({ nodeId: 'y' }), why: 'first' }]);
  });

  it("matches addresses exactly, as strings: 'A:x' doesn't match 'a:x'", () => {
    const step = fixture()[0];
    const upper = note('A:x');
    const { steps, skipped } = withNotes([{ ...step, canvasId: 'a' } as DiffStep], [upper], addressOf);
    expect(skipped).toEqual([upper]);
    expect(steps).toEqual([{ step: { ...step, canvasId: 'a' } }]);
  });

  it('returns nothing for no steps', () => {
    expect(withNotes([], [note('a:x')], addressOf)).toEqual({ steps: [], skipped: [note('a:x')] });
  });
});

describe('diffSteps paths and combined order', () => {
  it('gives each step the canvas path below the root', () => {
    const base = tree(
      makeCanvas({ nodes: [makeNode({ id: 'n1', description: 'old' })] }),
      makeCanvas({ nodes: [makeRefNode({ id: 'b' })] }),
      makeCanvas({ nodes: [makeNode({ id: 'r1', description: 'old' }), makeRefNode({ id: 'a' })] }),
    );
    const current = tree(
      makeCanvas({ nodes: [makeNode({ id: 'n1', description: 'new' })] }),
      makeCanvas({ nodes: [makeRefNode({ id: 'b' }), makeNode({ id: 'x' })] }),
      makeCanvas({ nodes: [makeNode({ id: 'r1', description: 'new' }), makeRefNode({ id: 'a' })] }),
    );
    const { steps } = run(base, current);
    expect(steps.map((s) => s.path)).toEqual([[], ['a'], ['a', 'b']]);
  });

  it('gives edge steps their canvas path too', () => {
    const nodes = [makeNode({ id: 'x' }), makeNode({ id: 'y' })];
    const mk = (edges: ReturnType<typeof edge>[]) => ({
      [ROOT]: makeCanvas({ nodes: [makeRefNode({ id: 'a' })] }),
      a: makeCanvas({ nodes, edges }),
    });
    const { steps } = run(mk([]), mk([edge('x', 'y')]));
    expect(steps.map((s) => [s.kind, s.path])).toEqual([['edge', ['a']]]);
  });

  it("keeps an extending map's combined order: base entries before the patch's additions", () => {
    const baseNodes = [makeNode({ id: 'b1', description: 'old' }), makeNode({ id: 'b2' })];
    const base = { [ROOT]: makeCanvas({ nodes: baseNodes }) };
    const current = {
      [ROOT]: makeCanvas({ nodes: [makeNode({ id: 'b1', description: 'new' }), makeNode({ id: 'b2' }), makeNode({ id: 'p1' })] }),
    };
    expect(ids(run(base, current).steps)).toEqual([`${ROOT}:b1:modified`, `${ROOT}:p1:added`]);
  });
});
