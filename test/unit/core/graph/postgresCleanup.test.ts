import { describe, expect, it } from 'vitest';
import { applyPatches } from 'immer';
import { previewPostgresCleanup } from '@/core/graph/postgresCleanup';
import type { Canvas, Edge, NodeJob } from '@/types';
import { stackRegistry, STACK_TYPE } from '../../../helpers/stackTypes';

const registry = stackRegistry();
const database = { type: 'data/database', name: 'orders', args: { engine: 'MySQL', replicas: 2, extra: 7 } };
const vector = { type: 'ai/vector-store', name: 'search', args: { engine: 'pgvector', dimensions: 128 } };
const arrow = { from: { node: 'pg', port: 'replication-out' }, to: { node: 'copy' }, label: 'Copy' };
const named = { ...arrow, from: { ...arrow.from, job: 'orders' } };

function input(jobs: NodeJob[] = [database], edges: Edge[] = [arrow]) {
  const canvas: Canvas = { nodes: [{ id: 'pg', type: 'test-stack/server', jobs }], edges };
  return { file: 'main.yaml', own: canvas, canvas, registry, patch: false, official: () => true };
}

describe('retired database fields', () => {
  it('reaches an implicit job and leaves the endpoint and other args intact', () => {
    const original = input();
    const plan = previewPostgresCleanup(original);
    expect(plan.pending.map((item) => item.job)).toEqual(['orders', 'orders', 'orders']);
    expect(plan.data!.edges).toEqual([{ ...arrow, from: { node: 'pg' } }]);
    expect(plan.data!.nodes![0]).toMatchObject({ jobs: [{ args: { extra: 7 } }] });
    expect(applyPatches(plan.data!, plan.inversePatches)).toEqual(original.canvas);
  });

  it('edits named jobs and protects ambiguous arrows', () => {
    const plan = previewPostgresCleanup(input([database, vector], [named, arrow]));
    expect(plan.skipped).toHaveLength(1);
    expect(plan.data!.edges).toEqual([{ ...arrow, from: { node: 'pg', job: 'orders' } }, arrow]);
    expect(plan.data!.nodes![0]).not.toHaveProperty('jobs.1.args.engine');
  });

  it('keeps the old binding if stripping it would collapse two arrows', () => {
    const original = input([database], [arrow, { ...arrow, from: { node: 'pg' } }]);
    const plan = previewPostgresCleanup(original);
    expect(plan.skipped[0].reason).toMatch(/duplicate/i);
    expect(plan.data!.edges).toEqual(original.canvas.edges);
  });

  it('leaves a same-named own port alone', () => {
    const ownPort = { ...STACK_TYPE, spec: { ...STACK_TYPE.spec, ports: [{ name: 'replication-out', direction: 'outbound' as const, protocol: ['Replication'] }] } };
    const plan = previewPostgresCleanup({ ...input(), registry: { ...registry, resolve: (key) => key === 'test-stack/server' ? ownPort : registry.resolve(key) } });
    expect(plan.data!.edges).toEqual([arrow]);
  });

  it('never migrates a project type that shadows an official one', () => {
    const plan = previewPostgresCleanup({ ...input(), official: () => false });
    expect(plan.pending).toHaveLength(0);
    expect(plan.skipped).toHaveLength(3);
  });

  it('edits only local appends and added edges in a patch', () => {
    const own = { nodes: [{ id: 'pg', jobs: { append: [vector] } }], edges: [{ ...named, add: true }] };
    const plan = previewPostgresCleanup({ ...input([database, vector], [named]), patch: true, own });
    expect(plan.skipped).toHaveLength(2);
    expect(plan.data!.nodes![0]).not.toHaveProperty('jobs.append.0.args.engine');
    expect(plan.data!.edges![0]).toEqual({ ...named, from: { node: 'pg', job: 'orders' }, add: true });
  });
});
