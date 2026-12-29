import { describe, it, expect } from 'vitest';
import { enablePatches, applyPatches } from 'immer';
import type { Canvas, Edge, InlineNode, Node, NodeJob } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import {
  applyJobEdit,
  isUnusedJob,
  mergePreview,
  mergeRefusal,
  proposeJobName,
  type JobEdit,
} from '@/core/graph/jobEdits';
import { stackRegistry } from '../../../helpers/stackTypes';

enablePatches();

const reg = stackRegistry();
const NOTE = { author: 'a', content: 'primary store' };
const ORDERS_DB: InlineNode = {
  id: 'orders-db',
  type: 'data/database',
  displayName: 'Orders DB',
  args: { engine: 'PostgreSQL', replicas: 1 },
  notes: [NOTE],
  codeRefs: ['src/db'],
};
const PG: InlineNode = { id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'database' }] };
const SVC_TO_BOX: Edge = { from: { node: 'svc' }, to: { node: 'orders-db' } };
const BOX_TO_PG: Edge = { from: { node: 'orders-db' }, to: { node: 'pg' } };
const SEARCH_TO_PG: Edge = { from: { node: 'search' }, to: { node: 'pg' } };
const VEC_JOB: NodeJob = { type: 'ai/vector-store', name: 'embeddings' };
/** pg with its unused default job and a second job: a jobless arrow on it reaches neither. */
const TWO_JOBS: InlineNode = { ...PG, jobs: [...PG.jobs!, VEC_JOB] };

/** svc, search, the box orders-db, the stack pg with an unused default job, and zone vpc around both. */
function canvas(extra: { nodes?: Node[]; edges?: Edge[]; box?: Node; stack?: Node } = {}): Canvas {
  return {
    nodes: [
      { id: 'svc', type: 'compute/service' },
      { id: 'search', type: 'compute/service' },
      extra.box ?? ORDERS_DB,
      extra.stack ?? PG,
      { id: 'vpc', type: 'zone/network', contains: ['orders-db', 'pg'] },
      ...(extra.nodes ?? []),
    ],
    edges: [SVC_TO_BOX, BOX_TO_PG, ...(extra.edges ?? [])],
  };
}

const merge = (name = 'orders-db', boxId = 'orders-db', stackId = 'pg'): JobEdit => ({ kind: 'merge', boxId, stackId, name });

function data(r: EngineResult): Canvas {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r.error)}`);
  return r.data;
}

const nodeOf = (c: Canvas, id: string) => (c.nodes ?? []).find((n) => n.id === id) as InlineNode | undefined;
const jobsOn = (c: Canvas, id: string) => nodeOf(c, id)?.jobs ?? [];

describe('applyJobEdit: merge', () => {
  it('merge turns the box into a job named as asked, carrying its content fields', () => {
    const out = data(applyJobEdit(canvas(), merge('orders'), reg));
    expect(jobsOn(out, 'pg')).toEqual([
      {
        type: 'data/database',
        name: 'orders',
        displayName: 'Orders DB',
        args: { engine: 'PostgreSQL', replicas: 1 },
        notes: [NOTE],
        codeRefs: ['src/db'],
      },
    ]);
    expect(nodeOf(out, 'orders-db')).toBeUndefined();
  });

  it("merge re-points the box's arrows to the stack with job set, ports kept", () => {
    const portEdge: Edge = {
      from: { node: 'search', port: 'http-out' },
      to: { node: 'orders-db', port: 'query-in' },
      protocol: 'SQL',
      label: 'reads',
    };
    const outbound: Edge = { from: { node: 'orders-db', port: 'replication-out' }, to: { node: 'svc' } };
    const out = data(applyJobEdit(canvas({ edges: [portEdge, outbound] }), merge(), reg));
    expect(out.edges).toEqual([
      { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } },
      {
        from: { node: 'search', port: 'http-out' },
        to: { node: 'pg', port: 'query-in', job: 'orders-db' },
        protocol: 'SQL',
        label: 'reads',
      },
      { from: { node: 'pg', port: 'replication-out', job: 'orders-db' }, to: { node: 'svc' } },
    ]);
  });

  it('merge replaces an unused default job of the same type', () => {
    const out = data(applyJobEdit(canvas(), merge(), reg));
    expect(jobsOn(out, 'pg').map((j) => j.name)).toEqual(['orders-db']);
  });

  it("merge keeps a default job that has an arrow, and names it on the stack's jobless arrows", () => {
    const queryEdge: Edge = { from: { node: 'svc' }, to: { node: 'pg', port: 'query-in' } };
    const out = data(applyJobEdit(canvas({ edges: [SEARCH_TO_PG, queryEdge] }), merge(), reg));
    expect(jobsOn(out, 'pg').map((j) => j.name)).toEqual(['database', 'orders-db']);
    expect(out.edges).toEqual([
      { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } },
      { from: { node: 'search' }, to: { node: 'pg', job: 'database' } },
      { from: { node: 'svc' }, to: { node: 'pg', port: 'query-in', job: 'database' } },
    ]);
  });

  it('an own-port arrow stays jobless when the stack gains a second job', () => {
    const backup: Edge = { from: { node: 'pg', port: 'backup-out' }, to: { node: 'obj' } };
    const out = data(applyJobEdit(
      canvas({ nodes: [{ id: 'obj', type: 'data/object-storage' }], edges: [SEARCH_TO_PG, backup] }),
      merge(),
      reg,
    ));
    expect(jobsOn(out, 'pg')).toHaveLength(2);
    expect(out.edges).toContainEqual(backup);
    expect(out.edges).toContainEqual({ from: { node: 'search' }, to: { node: 'pg', job: 'database' } });
  });

  it('merge drops the arrow between the box and the stack', () => {
    const back: Edge = { from: { node: 'pg', port: 'backup-out' }, to: { node: 'orders-db' } };
    const out = data(applyJobEdit(canvas({ edges: [back] }), merge(), reg));
    expect(out.edges).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } }]);
  });

  it('merge drops a re-pointed arrow that duplicates one the stack already has', () => {
    const named: Edge = { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' }, label: 'kept' };
    const out = data(applyJobEdit(canvas({ edges: [named] }), merge(), reg));
    expect(out.edges).toEqual([named]);
  });

  it("merge takes the box out of every zone's contains", () => {
    const out = data(applyJobEdit(
      canvas({ nodes: [{ id: 'dmz', type: 'zone/network', contains: ['orders-db'], acceptsFrom: ['orders-db', 'svc'] }] }),
      merge(),
      reg,
    ));
    expect(nodeOf(out, 'vpc')?.contains).toEqual(['pg']);
    expect(nodeOf(out, 'dmz')?.contains).toEqual([]);
    expect(nodeOf(out, 'dmz')?.acceptsFrom).toEqual(['svc']);
  });

  it('merge pins no arrow when the stack had two jobs, even when it replaces one', () => {
    const out = data(applyJobEdit(canvas({ stack: TWO_JOBS, edges: [SEARCH_TO_PG] }), merge(), reg));
    expect(out.edges).toContainEqual(SEARCH_TO_PG);
    expect(jobsOn(out, 'pg').map((j) => j.name).sort()).toEqual(['embeddings', 'orders-db']);
  });

  it('the merged job takes the place of the default job it replaces', () => {
    const out = data(applyJobEdit(canvas({ stack: TWO_JOBS }), merge('orders'), reg));
    expect(jobsOn(out, 'pg')).toEqual([
      expect.objectContaining({ type: 'data/database', name: 'orders' }),
      VEC_JOB,
    ]);
  });

  it('merge may take the name of the default job it replaces', () => {
    const out = data(applyJobEdit(canvas(), merge('database'), reg));
    expect(jobsOn(out, 'pg')).toEqual([expect.objectContaining({ name: 'database', displayName: 'Orders DB' })]);
  });

  const refusals: [string, Canvas, JobEdit, unknown][] = [
    ['a missing box', canvas(), merge('x', 'nope'), { code: 'NODE_NOT_FOUND', nodeId: 'nope' }],
    ['a missing stack', canvas(), merge('x', 'orders-db', 'nope'), { code: 'NODE_NOT_FOUND', nodeId: 'nope' }],
    [
      'a zone box',
      canvas({ box: { ...ORDERS_DB, trust: 'internal' } }),
      merge(),
      { code: 'JOB_MERGE_REFUSED', nodeId: 'orders-db', reason: 'zone' },
    ],
    [
      'a linked box',
      canvas({ box: { ...ORDERS_DB, link: { project: 'billing', node: 'orders-db' } } }),
      merge(),
      { code: 'JOB_MERGE_REFUSED', nodeId: 'orders-db', reason: 'link' },
    ],
    [
      'a ref box',
      canvas({ box: { id: 'orders-db', ref: 'orders-db.yaml' } }),
      merge(),
      { code: 'JOB_MERGE_REFUSED', nodeId: 'orders-db', reason: 'ref' },
    ],
    [
      'a typeless box',
      canvas({ box: { id: 'orders-db' } as unknown as Node }),
      merge(),
      { code: 'JOB_MERGE_REFUSED', nodeId: 'orders-db', reason: 'untyped' },
    ],
    [
      'a box with jobs',
      canvas({ box: { ...ORDERS_DB, jobs: [{ type: 'data/database', name: 'inner' }] } }),
      merge(),
      { code: 'JOB_MERGE_REFUSED', nodeId: 'orders-db', reason: 'has-jobs' },
    ],
    ['the same node', canvas(), merge('x', 'pg', 'pg'), { code: 'JOB_MERGE_REFUSED', nodeId: 'pg', reason: 'same-node' }],
    [
      'a type not implemented',
      canvas(),
      merge('svc', 'svc'),
      { code: 'JOB_NOT_IMPLEMENTED', nodeId: 'pg', type: 'compute/service' },
    ],
    ['a name taken', canvas({ edges: [SEARCH_TO_PG] }), merge('database'), { code: 'JOB_NAME_TAKEN', nodeId: 'pg', job: 'database' }],
    ['a name invalid', canvas(), merge('Orders DB'), { code: 'JOB_NAME_INVALID', job: 'Orders DB' }],
  ];

  it.each(refusals)('merge refuses %s', (_name, input, edit, error) => {
    expect(applyJobEdit(input, edit, reg)).toEqual({ ok: false, error });
  });

  it('merge undoes in one step', () => {
    const input = canvas({ edges: [SEARCH_TO_PG] });
    const r = applyJobEdit(input, merge(), reg);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.data).not.toEqual(input);
    expect(applyPatches(r.data, r.inversePatches)).toEqual(input);
    expect(applyPatches(input, r.patches)).toEqual(r.data);
  });
});

describe('mergeRefusal', () => {
  it('gives the refusals that do not depend on the name', () => {
    expect(mergeRefusal(canvas(), 'orders-db', 'pg', reg)).toBeUndefined();
    expect(mergeRefusal(canvas({ edges: [SEARCH_TO_PG] }), 'orders-db', 'pg', reg)).toBeUndefined();
    expect(mergeRefusal(canvas(), 'svc', 'pg', reg)).toEqual({ code: 'JOB_NOT_IMPLEMENTED', nodeId: 'pg', type: 'compute/service' });
    expect(mergeRefusal(canvas(), 'orders-db', 'svc', reg)).toEqual({ code: 'JOB_NOT_IMPLEMENTED', nodeId: 'svc', type: 'data/database' });
  });

  it('checks the type key of a versioned box against the stack type', () => {
    const box = { ...ORDERS_DB, type: 'data/database@^1.0.0' };
    expect(mergeRefusal(canvas({ box }), 'orders-db', 'pg', reg)).toBeUndefined();
    const out = data(applyJobEdit(canvas({ box }), merge(), reg));
    expect(jobsOn(out, 'pg')[0].type).toBe('data/database@^1.0.0');
  });
});

describe('mergePreview', () => {
  it('reports the unused default job it replaces and the arrows it drops', () => {
    const back: Edge = { from: { node: 'pg', port: 'backup-out' }, to: { node: 'orders-db' } };
    expect(mergePreview(canvas({ edges: [back] }), 'orders-db', 'pg', reg)).toEqual({
      taken: [],
      replaces: 'database',
      dropped: 2,
    });
  });

  it('keeps a used default job among the names taken', () => {
    expect(mergePreview(canvas({ edges: [SEARCH_TO_PG] }), 'orders-db', 'pg', reg)).toEqual({ taken: ['database'], dropped: 1 });
  });

  it('replaces only the default job, and only for a box of its type', () => {
    const vec: Node = { id: 'emb', type: 'ai/vector-store' };
    const stack: InlineNode = { ...PG, jobs: [{ type: 'ai/vector-store', name: 'vector-store' }] };
    const c: Canvas = { nodes: [vec, stack], edges: [] };
    expect(mergePreview(c, 'emb', 'pg', reg)).toEqual({ taken: ['vector-store'], dropped: 0 });
    expect(mergePreview(canvas(), 'svc', 'pg', reg)).toEqual({ taken: ['database'], dropped: 0 });
  });
});

describe('isUnusedJob', () => {
  const DEFAULT: NodeJob = { type: 'data/database', name: 'database' };
  const stack = (job: NodeJob): InlineNode => ({ ...PG, jobs: [job] });
  const on = (job: NodeJob, edges: Edge[] = []): Canvas => ({ nodes: [{ id: 'svc', type: 'compute/service' }, stack(job)], edges });

  it('is true for a bare job no arrow reaches', () => {
    expect(isUnusedJob(on(DEFAULT), stack(DEFAULT), DEFAULT, reg)).toBe(true);
    const own: Edge = { from: { node: 'pg', port: 'backup-out' }, to: { node: 'svc' } };
    expect(isUnusedJob(on(DEFAULT, [own]), stack(DEFAULT), DEFAULT, reg)).toBe(true);
    const empty: NodeJob = { ...DEFAULT, args: {}, notes: [], codeRefs: [] };
    expect(isUnusedJob(on(empty), stack(empty), empty, reg)).toBe(true);
  });

  const used: [string, NodeJob, Edge[]][] = [
    ['a jobless arrow on a one-job node', DEFAULT, [{ from: { node: 'svc' }, to: { node: 'pg' } }]],
    ['an arrow naming it', DEFAULT, [{ from: { node: 'pg', job: 'database' }, to: { node: 'svc' } }]],
    ['a displayName', { ...DEFAULT, displayName: 'DB' }, []],
    ['a description', { ...DEFAULT, description: 'd' }, []],
    ['args', { ...DEFAULT, args: { engine: 'PostgreSQL' } }, []],
    ['notes', { ...DEFAULT, notes: [NOTE] }, []],
    ['codeRefs', { ...DEFAULT, codeRefs: ['src/db'] }, []],
  ];
  it.each(used)('is false with %s', (_name, job, edges) => {
    expect(isUnusedJob(on(job, edges), stack(job), job, reg)).toBe(false);
  });

  it('ignores arrows to the node it is told to ignore', () => {
    const edges: Edge[] = [{ from: { node: 'svc' }, to: { node: 'pg' } }];
    expect(isUnusedJob(on(DEFAULT, edges), stack(DEFAULT), DEFAULT, reg, 'svc')).toBe(true);
  });
});

describe('proposeJobName', () => {
  const cases: [string, string[], string][] = [
    ['orders-db', [], 'orders-db'],
    ['Orders_DB', [], 'orders-db'],
    ['node-1a2b3c4d', ['node-1a2b3c4d'], 'node-1a2b3c4d-2'],
    ['9x', [], 'job-9x'],
    ['', [], 'job'],
    ['--Orders  DB!--', [], 'orders-db'],
    ['db', ['db', 'db-2'], 'db-3'],
    ['', ['job'], 'job-2'],
  ];
  it.each(cases)('proposeJobName(%j, %j) is %j', (id, taken, expected) => {
    expect(proposeJobName(id, taken)).toBe(expected);
  });
});
