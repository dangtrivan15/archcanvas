import { describe, it, expect } from 'vitest';
import { enablePatches, applyPatches } from 'immer';
import type { Canvas, Edge, InlineNode, Node, NodeJob, Position } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import {
  applyJobEdit,
  isUnusedJob,
  mergePreview,
  mergeRefusal,
  movePreview,
  proposeJobName,
  proposeNodeId,
  type JobEdit,
} from '@/core/graph/jobEdits';
import type { Resolver } from '@/core/graph/jobs';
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

// --- Move, split and rename ---

/** A job with every content field set. */
const DB_JOB: NodeJob = {
  type: 'data/database',
  name: 'database',
  displayName: 'Orders DB',
  description: 'Orders and payments',
  args: { engine: 'PostgreSQL', replicas: 1 },
  notes: [NOTE],
  codeRefs: ['src/db'],
};
const PG_TWO: InlineNode = { id: 'pg', type: 'test-stack/server', jobs: [DB_JOB, VEC_JOB] };
/** A second stack with an unused default job. */
const PG2: InlineNode = { ...PG, id: 'pg2' };
/** pg with one job, which its jobless arrows reach. */
const PG_ONE: InlineNode = { ...PG_TWO, jobs: [DB_JOB] };

const READS: Edge = {
  from: { node: 'svc', port: 'http-out' },
  to: { node: 'pg', job: 'database', port: 'query-in' },
  protocol: 'SQL',
  label: 'reads',
};
const REPLICATES: Edge = { from: { node: 'pg', job: 'database', port: 'replication-out' }, to: { node: 'search' } };
const SEARCHES: Edge = { from: { node: 'search' }, to: { node: 'pg', job: 'embeddings' } };
const BACKUP: Edge = { from: { node: 'pg', port: 'backup-out' }, to: { node: 'svc' } };

/** svc and search; pg doing two jobs, inside zone vpc; pg2 with an unused default job. */
function stacks(extra: { nodes?: Node[]; edges?: Edge[]; pg?: Node; pg2?: Node } = {}): Canvas {
  return {
    nodes: [
      { id: 'svc', type: 'compute/service' },
      { id: 'search', type: 'compute/service' },
      extra.pg ?? PG_TWO,
      extra.pg2 ?? PG2,
      { id: 'vpc', type: 'zone/network', contains: ['pg'] },
      ...(extra.nodes ?? []),
    ],
    edges: extra.edges ?? [],
  };
}

const move = (name = 'database', toId = 'pg2', job = 'database', fromId = 'pg'): JobEdit => ({ kind: 'move', fromId, job, toId, name });
const split = (newId = 'orders-db', position?: Position, job = 'database', nodeId = 'pg'): JobEdit => ({
  kind: 'split',
  nodeId,
  job,
  newId,
  ...(position ? { position } : {}),
});
const rename = (name: string, job = 'database', nodeId = 'pg'): JobEdit => ({ kind: 'rename', nodeId, job, name });

describe('applyJobEdit: move', () => {
  it("move re-points the job's arrows; only node and, when renamed, job change; ports stay", () => {
    const input = stacks({ edges: [READS, REPLICATES, SEARCHES, BACKUP] });
    const out = data(applyJobEdit(input, move('orders'), reg));
    expect(out.edges).toStrictEqual([
      {
        from: { node: 'svc', port: 'http-out' },
        to: { node: 'pg2', job: 'orders', port: 'query-in' },
        protocol: 'SQL',
        label: 'reads',
      },
      { from: { node: 'pg2', job: 'orders', port: 'replication-out' }, to: { node: 'search' } },
      SEARCHES,
      BACKUP,
    ]);
    expect(jobsOn(out, 'pg')).toEqual([VEC_JOB]);
    expect(jobsOn(out, 'pg2')).toEqual([{ ...DB_JOB, name: 'orders' }]);

    const kept = data(applyJobEdit(input, move('database'), reg));
    expect(kept.edges![0].to).toStrictEqual({ node: 'pg2', job: 'database', port: 'query-in' });
  });

  it('moving the only job of a node re-points its jobless arrows and names the job on them', () => {
    const edges: Edge[] = [
      { from: { node: 'svc' }, to: { node: 'pg' } },
      { from: { node: 'search' }, to: { node: 'pg', port: 'query-in' } },
      BACKUP,
      { from: { node: 'search' }, to: { node: 'pg2' } },
    ];
    // pg2 does one other job, which its jobless arrow reaches: it gains a second job.
    const out = data(applyJobEdit(stacks({ pg: PG_ONE, pg2: { ...PG2, jobs: [VEC_JOB] }, edges }), move(), reg));
    expect(out.edges).toStrictEqual([
      { from: { node: 'svc' }, to: { node: 'pg2', job: 'database' } },
      { from: { node: 'search' }, to: { node: 'pg2', port: 'query-in', job: 'database' } },
      BACKUP,
      { from: { node: 'search' }, to: { node: 'pg2', job: 'embeddings' } },
    ]);
    expect(nodeOf(out, 'pg')).toStrictEqual({ id: 'pg', type: 'test-stack/server' });
    expect(jobsOn(out, 'pg2')).toEqual([VEC_JOB, DB_JOB]);
  });

  it('move refuses a target that does not implement the job type', () => {
    expect(applyJobEdit(stacks(), move('database', 'svc'), reg)).toEqual({
      ok: false,
      error: { code: 'JOB_NOT_IMPLEMENTED', nodeId: 'svc', type: 'data/database' },
    });
  });

  const refusals: [string, Canvas, JobEdit, unknown][] = [
    ['a missing node', stacks(), move('x', 'pg2', 'database', 'nope'), { code: 'NODE_NOT_FOUND', nodeId: 'nope' }],
    ['a missing target', stacks(), move('x', 'nope'), { code: 'NODE_NOT_FOUND', nodeId: 'nope' }],
    ['a job not there', stacks(), move('x', 'pg2', 'nope'), { code: 'JOB_NOT_FOUND', nodeId: 'pg', job: 'nope' }],
    ['the same node', stacks(), move('x', 'pg'), { code: 'JOB_MERGE_REFUSED', nodeId: 'pg', reason: 'same-node' }],
    ['a name invalid', stacks(), move('Orders DB'), { code: 'JOB_NAME_INVALID', job: 'Orders DB' }],
    [
      'a name taken by a default job in use',
      stacks({ edges: [{ from: { node: 'svc' }, to: { node: 'pg2' } }] }),
      move('database'),
      { code: 'JOB_NAME_TAKEN', nodeId: 'pg2', job: 'database' },
    ],
  ];

  it.each(refusals)('move refuses %s', (_name, input, edit, error) => {
    expect(applyJobEdit(input, edit, reg)).toEqual({ ok: false, error });
  });

  it("move drops the arrows between the job and the target, and keeps the node's other arrows to it", () => {
    const jobToPg2: Edge = { from: { node: 'pg', job: 'database' }, to: { node: 'pg2' } };
    const vecToPg2: Edge = { from: { node: 'pg', job: 'embeddings' }, to: { node: 'pg2' } };
    const out = data(applyJobEdit(stacks({ edges: [jobToPg2, vecToPg2] }), move('orders'), reg));
    // vecToPg2 uses pg2's default job, so it stays, and pg2 now has two jobs.
    expect(out.edges).toStrictEqual([{ from: { node: 'pg', job: 'embeddings' }, to: { node: 'pg2', job: 'database' } }]);
    expect(jobsOn(out, 'pg2').map((j) => j.name)).toEqual(['database', 'orders']);
  });

  it("move pins no arrow when the target had two jobs, and the job takes the replaced default's place", () => {
    const searchToPg2: Edge = { from: { node: 'search' }, to: { node: 'pg2' } };
    const out = data(applyJobEdit(stacks({ pg2: { ...TWO_JOBS, id: 'pg2' }, edges: [searchToPg2] }), move('orders'), reg));
    expect(out.edges).toStrictEqual([searchToPg2]);
    expect(jobsOn(out, 'pg2')).toEqual([{ ...DB_JOB, name: 'orders' }, VEC_JOB]);
  });
});

describe('movePreview', () => {
  it("movePreview refuses a target that can't do the job, and reports a default job it would replace", () => {
    expect(movePreview(stacks(), 'pg', 'database', 'svc', reg)).toEqual({
      taken: [],
      refusal: { code: 'JOB_NOT_IMPLEMENTED', nodeId: 'svc', type: 'data/database' },
      dropped: 0,
    });
    expect(movePreview(stacks(), 'pg', 'database', 'pg2', reg)).toEqual({ taken: [], replaces: 'database', dropped: 0 });
  });

  it('counts only the arrows the move keeps as a use of the default job', () => {
    const jobToPg2: Edge = { from: { node: 'pg', job: 'database' }, to: { node: 'pg2' } };
    const vecToPg2: Edge = { from: { node: 'pg', job: 'embeddings' }, to: { node: 'pg2' } };
    expect(movePreview(stacks({ edges: [jobToPg2] }), 'pg', 'database', 'pg2', reg)).toEqual({ taken: [], replaces: 'database', dropped: 1 });
    expect(movePreview(stacks({ edges: [vecToPg2] }), 'pg', 'database', 'pg2', reg)).toEqual({ taken: ['database'], dropped: 0 });
  });

  it('counts the arrows between the job and the target, which the move drops', () => {
    const backup: Edge = { from: { node: 'pg2', port: 'backup-out' }, to: { node: 'pg', job: 'database' }, label: 'nightly' };
    const reads: Edge = { from: { node: 'pg', job: 'database' }, to: { node: 'pg2' } };
    const input = stacks({ edges: [backup, reads, READS, SEARCHES] });
    expect(movePreview(input, 'pg', 'database', 'pg2', reg)).toEqual({ taken: [], replaces: 'database', dropped: 2 });
    const out = data(applyJobEdit(input, move(), reg));
    expect(out.edges).toHaveLength(2);
    expect(out.edges).not.toContainEqual(expect.objectContaining({ label: 'nightly' }));
  });

  it("gives the target's job names with the other refusals that don't depend on the name, and drops nothing", () => {
    expect(movePreview(stacks(), 'pg', 'nope', 'pg2', reg)).toEqual({
      taken: ['database'],
      refusal: { code: 'JOB_NOT_FOUND', nodeId: 'pg', job: 'nope' },
      dropped: 0,
    });
    expect(movePreview(stacks(), 'pg', 'database', 'pg', reg)).toEqual({
      taken: ['database', 'embeddings'],
      refusal: { code: 'JOB_MERGE_REFUSED', nodeId: 'pg', reason: 'same-node' },
      dropped: 0,
    });
    expect(movePreview(stacks(), 'pg', 'database', 'nope', reg)).toEqual({
      taken: [],
      refusal: { code: 'NODE_NOT_FOUND', nodeId: 'nope' },
      dropped: 0,
    });
  });

  it('takes anything that resolves types, not only a whole registry', () => {
    const resolver: Resolver = { resolve: (type) => reg.resolve(type) };
    expect(movePreview(stacks(), 'pg', 'database', 'pg2', resolver)).toEqual(movePreview(stacks(), 'pg', 'database', 'pg2', reg));
    expect(mergePreview(canvas(), 'orders-db', 'pg', resolver)).toEqual(mergePreview(canvas(), 'orders-db', 'pg', reg));
    expect(mergeRefusal(canvas(), 'orders-db', 'pg', resolver)).toBeUndefined();
    expect(isUnusedJob(canvas(), PG, PG.jobs![0], resolver)).toBe(false);
    expect(data(applyJobEdit(canvas(), merge(), resolver))).toEqual(data(applyJobEdit(canvas(), merge(), reg)));
  });
});

describe('applyJobEdit: split', () => {
  it("split makes a box with the job's content at the position, and re-points its arrows without job", () => {
    const out = data(applyJobEdit(stacks({ edges: [READS, REPLICATES, SEARCHES, BACKUP] }), split('orders-db', { x: 40, y: 80 }), reg));
    expect(nodeOf(out, 'orders-db')).toStrictEqual({
      id: 'orders-db',
      type: 'data/database',
      displayName: 'Orders DB',
      description: 'Orders and payments',
      args: { engine: 'PostgreSQL', replicas: 1 },
      notes: [NOTE],
      codeRefs: ['src/db'],
      position: { x: 40, y: 80 },
    });
    expect(out.edges).toStrictEqual([
      {
        from: { node: 'svc', port: 'http-out' },
        to: { node: 'orders-db', port: 'query-in' },
        protocol: 'SQL',
        label: 'reads',
      },
      { from: { node: 'orders-db', port: 'replication-out' }, to: { node: 'search' } },
      SEARCHES,
      BACKUP,
    ]);
    expect(jobsOn(out, 'pg')).toEqual([VEC_JOB]);
  });

  it("splitting a node's only job re-points its jobless arrows and leaves its own-port arrows", () => {
    const edges: Edge[] = [{ from: { node: 'svc' }, to: { node: 'pg' } }, BACKUP];
    const out = data(applyJobEdit(stacks({ pg: PG_ONE, edges }), split(), reg));
    expect(out.edges).toStrictEqual([{ from: { node: 'svc' }, to: { node: 'orders-db' } }, BACKUP]);
    expect(nodeOf(out, 'pg')).toStrictEqual({ id: 'pg', type: 'test-stack/server' });
    expect(nodeOf(out, 'orders-db')).not.toHaveProperty('position');
  });

  it('split drops a re-pointed arrow that duplicates another', () => {
    // On a one-job node, both arrows reach the job; on the box they are one arrow.
    const named: Edge = { from: { node: 'svc' }, to: { node: 'pg', job: 'database' }, label: 'kept' };
    const jobless: Edge = { from: { node: 'svc' }, to: { node: 'pg' } };
    const out = data(applyJobEdit(stacks({ pg: PG_ONE, edges: [named, jobless] }), split(), reg));
    expect(out.edges).toStrictEqual([{ from: { node: 'svc' }, to: { node: 'orders-db' }, label: 'kept' }]);
  });

  it('the split box joins the zones that hold its source node', () => {
    const zones = [
      { id: 'dmz', type: 'zone/network', contains: { append: ['svc', 'pg'] } },
      { id: 'edge', type: 'zone/network', contains: ['svc'] },
    ] as unknown as Node[];
    const out = data(applyJobEdit(stacks({ nodes: zones }), split(), reg));
    expect(nodeOf(out, 'vpc')?.contains).toEqual(['pg', 'orders-db']);
    expect(nodeOf(out, 'dmz')?.contains).toEqual({ append: ['svc', 'pg', 'orders-db'] });
    expect(nodeOf(out, 'edge')?.contains).toEqual(['svc']);
  });

  const refusals: [string, JobEdit, unknown][] = [
    ['an id in use', split('svc'), { code: 'DUPLICATE_NODE_ID', nodeId: 'svc' }],
    ["its own node's id", split('pg'), { code: 'DUPLICATE_NODE_ID', nodeId: 'pg' }],
    ['a job not there', split('orders-db', undefined, 'nope'), { code: 'JOB_NOT_FOUND', nodeId: 'pg', job: 'nope' }],
    ['a missing node', split('orders-db', undefined, 'database', 'nope'), { code: 'NODE_NOT_FOUND', nodeId: 'nope' }],
  ];

  it.each(refusals)('split refuses %s', (_name, edit, error) => {
    expect(applyJobEdit(stacks(), edit, reg)).toEqual({ ok: false, error });
  });
});

describe('applyJobEdit: rename', () => {
  it('rename renames the job and every arrow end that names it', () => {
    const out = data(applyJobEdit(stacks({ edges: [READS, REPLICATES, SEARCHES, BACKUP] }), rename('orders'), reg));
    expect(jobsOn(out, 'pg')).toEqual([{ ...DB_JOB, name: 'orders' }, VEC_JOB]);
    expect(out.edges).toStrictEqual([
      { ...READS, to: { node: 'pg', job: 'orders', port: 'query-in' } },
      { ...REPLICATES, from: { node: 'pg', job: 'orders', port: 'replication-out' } },
      SEARCHES,
      BACKUP,
    ]);
  });

  it('rename leaves a jobless arrow jobless', () => {
    const jobless: Edge = { from: { node: 'svc' }, to: { node: 'pg' } };
    const out = data(applyJobEdit(stacks({ pg: PG_ONE, edges: [jobless] }), rename('orders'), reg));
    expect(out.edges).toStrictEqual([jobless]);
    expect(jobsOn(out, 'pg').map((j) => j.name)).toEqual(['orders']);
  });

  it('rename to its own name changes nothing', () => {
    const input = stacks({ edges: [READS] });
    expect(applyJobEdit(input, rename('database'), reg)).toEqual({ ok: true, data: input, patches: [], inversePatches: [], warnings: [] });
  });

  const refusals: [string, JobEdit, unknown][] = [
    ['a missing node', rename('x', 'database', 'nope'), { code: 'NODE_NOT_FOUND', nodeId: 'nope' }],
    ['a job not there', rename('x', 'nope'), { code: 'JOB_NOT_FOUND', nodeId: 'pg', job: 'nope' }],
    ['a name invalid', rename('Orders DB'), { code: 'JOB_NAME_INVALID', job: 'Orders DB' }],
    ['a name taken', rename('embeddings'), { code: 'JOB_NAME_TAKEN', nodeId: 'pg', job: 'embeddings' }],
  ];

  it.each(refusals)('rename refuses %s', (_name, edit, error) => {
    expect(applyJobEdit(stacks(), edit, reg)).toEqual({ ok: false, error });
  });
});

describe('job edits round trip and undo', () => {
  it('merge then split gives back the original box and arrows (except position, color and zone membership)', () => {
    const box: InlineNode = { ...ORDERS_DB, description: 'Orders and payments', position: { x: 1, y: 2 }, color: '#ff6b6b' };
    const edges: Edge[] = [
      { from: { node: 'svc', port: 'http-out' }, to: { node: 'orders-db', port: 'query-in' }, protocol: 'SQL', label: 'reads' },
      { from: { node: 'orders-db', port: 'replication-out' }, to: { node: 'search' } },
    ];
    const merged = data(applyJobEdit({ ...canvas({ box }), edges }, merge(), reg));
    const out = data(applyJobEdit(merged, split('orders-db', undefined, 'orders-db'), reg));
    expect(nodeOf(out, 'orders-db')).toStrictEqual({
      id: 'orders-db',
      type: 'data/database',
      displayName: 'Orders DB',
      description: 'Orders and payments',
      args: { engine: 'PostgreSQL', replicas: 1 },
      notes: [NOTE],
      codeRefs: ['src/db'],
    });
    expect(out.edges).toStrictEqual(edges);
  });

  const edits: [string, JobEdit][] = [
    ['move', move('orders')],
    ['split', split('orders-db', { x: 1, y: 2 })],
    ['rename', rename('orders')],
  ];

  it.each(edits)('%s undoes in one step', (_name, edit) => {
    const input = stacks({ edges: [READS, REPLICATES, SEARCHES, BACKUP] });
    const r = applyJobEdit(input, edit, reg);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.data).not.toEqual(input);
    expect(applyPatches(r.data, r.inversePatches)).toEqual(input);
    expect(applyPatches(input, r.patches)).toEqual(r.data);
  });
});

describe('proposeNodeId', () => {
  const cases: [string, string[], string][] = [
    ['orders-db', ['orders-db'], 'orders-db-2'],
    ['orders-db', ['svc'], 'orders-db'],
    ['db', ['db', 'db-2'], 'db-3'],
  ];
  it.each(cases)('proposeNodeId(%j, %j) is %j', (name, taken, expected) => {
    expect(proposeNodeId(name, taken)).toBe(expected);
  });
});
