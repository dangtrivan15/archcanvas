import { describe, it, expect } from 'vitest';
import type { Node, NodeJob } from '@/types';
import { endReach, reachedDef, rolesOf, jobsOf, implementsOf, isStackType, defaultJobOf, jobLabel } from '@/core/graph/jobs';
import { STACK_TYPE, CHAINED_TYPE, stackRegistry } from '../../../helpers/stackTypes';
import { serviceNodeDef } from '../../../core/graph/helpers';

const job = (type: string, name: string): NodeJob => ({ type, name });
const DB = job('data/database', 'orders-db');
const VEC = job('ai/vector-store', 'embeddings');
const reg = stackRegistry();
const pg = (jobs?: NodeJob[], type = 'test-stack/server'): Node => ({ id: 'pg', type, ...(jobs ? { jobs } : {}) });

describe('endReach', () => {
  const cases: [string, Node, { node: string; job?: string; port?: string }, Record<string, unknown> | undefined][] = [
    ['no jobs, plain end', pg(), { node: 'pg' }, { kind: 'own', type: 'test-stack/server' }],
    ['no jobs, named job', pg(), { node: 'pg', job: 'x' }, { kind: 'job-unknown', job: 'x', type: 'test-stack/server' }],
    ['one job, plain end', pg([DB]), { node: 'pg' }, { kind: 'job', job: expect.objectContaining({ name: 'orders-db' }) }],
    ['one job, own port', pg([DB]), { node: 'pg', port: 'backup-out' }, { kind: 'own' }],
    ['one job, other port', pg([DB]), { node: 'pg', port: 'query-in' }, { kind: 'job' }],
    ['two jobs, named job', pg([DB, VEC]), { node: 'pg', job: 'embeddings' }, { kind: 'job', type: 'ai/vector-store' }],
    ['two jobs, plain end', pg([DB, VEC]), { node: 'pg' }, { kind: 'job-missing', type: 'test-stack/server' }],
    ['two jobs, own port', pg([DB, VEC]), { node: 'pg', port: 'backup-out' }, { kind: 'own' }],
    ['two jobs, unknown job', pg([DB, VEC]), { node: 'pg', job: 'nope' }, { kind: 'job-unknown' }],
    ['ref node', { id: 'sub', ref: 'sub' } as Node, { node: 'sub' }, undefined],
    ['unresolvable own type, named job and port', pg([DB], 'nope/missing'), { node: 'pg', job: 'orders-db', port: 'query-in' }, { kind: 'job' }],
  ];
  it.each(cases)('%s', (_n, node, end, expected) => {
    const r = endReach(node, end, reg);
    if (expected === undefined) expect(r).toBeUndefined();
    else expect(r).toMatchObject(expected);
  });

  it('strips the version from the reached type', () => {
    expect(endReach(pg([job('data/database@^1.0.0', 'd')]), { node: 'pg' }, reg)).toMatchObject({ type: 'data/database' });
    expect(endReach({ id: 'a', type: 'compute/service@1.0.0' }, { node: 'a' }, reg)).toEqual({ kind: 'own', type: 'compute/service' });
  });

  it('a typeless patch entry reaches nothing', () => {
    expect(endReach({ id: 'a' } as unknown as Node, { node: 'a' }, reg)).toBeUndefined();
  });
});

describe('reachedDef', () => {
  it('resolves the reached type', () => {
    expect(reachedDef(pg([DB, VEC]), { node: 'pg', job: 'embeddings' }, reg)?.metadata.name).toBe('vector-store');
    expect(reachedDef(pg(), { node: 'pg' }, reg)).toBe(STACK_TYPE);
    expect(reachedDef({ id: 's', ref: 's' } as Node, { node: 's' }, reg)).toBeUndefined();
  });
});

describe('jobsOf / rolesOf', () => {
  it('jobsOf is empty for a ref node or a node without jobs', () => {
    expect(jobsOf({ id: 's', ref: 's' } as Node)).toEqual([]);
    expect(jobsOf(pg())).toEqual([]);
    expect(jobsOf(pg([DB]))).toEqual([DB]);
  });

  it('rolesOf lists the own type first, then each job', () => {
    expect(rolesOf({ id: 'pg', type: 'test-stack/server', args: { version: '16' }, jobs: [{ type: 'data/database', name: 'orders-db', args: { replicas: 1 } }] }))
      .toEqual([{ type: 'test-stack/server', args: { version: '16' } }, { type: 'data/database', args: { replicas: 1 }, job: expect.objectContaining({ name: 'orders-db' }) }]);
  });

  it('rolesOf defaults missing args to {}', () => {
    expect(rolesOf(pg([DB])).map((r) => r.args)).toEqual([{}, {}]);
  });
});

describe('stack type helpers', () => {
  it('implementsOf / isStackType', () => {
    expect(implementsOf(STACK_TYPE)).toEqual(['data/database', 'ai/vector-store', 'security/auth-provider']);
    expect(implementsOf(undefined)).toEqual([]);
    expect(isStackType(STACK_TYPE)).toBe(true);
    expect(isStackType(CHAINED_TYPE)).toBe(true);
    expect(isStackType(serviceNodeDef)).toBe(false);
    expect(isStackType(undefined)).toBe(false);
  });

  it('defaultJobOf names the job after the first implemented type', () => {
    expect(defaultJobOf(STACK_TYPE)).toEqual({ type: 'data/database', name: 'database' });
    expect(defaultJobOf(serviceNodeDef)).toBeUndefined();
  });

  it('jobLabel', () => {
    expect(jobLabel({ type: 'data/database', name: 'orders-db', displayName: 'Orders DB' }, reg)).toBe('Database · Orders DB');
    expect(jobLabel({ type: 'ai/vector-store', name: 'embeddings' }, reg)).toBe('Vector Store · embeddings');
    expect(jobLabel({ type: 'nope/missing@1.0.0', name: 'x' }, reg)).toBe('nope/missing · x');
  });
});
