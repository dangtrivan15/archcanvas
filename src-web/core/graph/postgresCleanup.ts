import { applyPatches, enablePatches, type Patch } from 'immer';
import { listEntries, type Canvas, type PatchCanvas, type PropertyValue } from '@/types';
import { edgeKeyOf } from '@/types/edgeKey';
import { compareSemVer } from '../registry/version';
import type { NodeDefRegistry } from '../registry/core';
import { validateNode } from './validation';
import { endReach, jobsOf, rolesOf } from './jobs';

enablePatches();

export interface Retirement {
  file: string;
  node: string;
  job?: string;
  edge?: string;
  field: string;
  value: PropertyValue;
  reason?: string;
}

export function describeRetirement(item: Retirement): string {
  const target = item.node + (item.job ? ` [${item.job}]` : '') + (item.edge ? ` (${item.edge})` : '');
  return `${item.file} · ${target} · ${item.field} = ${JSON.stringify(item.value)}${item.reason ? ' — ' + item.reason : ''}`;
}

interface CleanupInput {
  file: string;
  /** The effective canvas determines types. Only a field present in the local source can be edited. */
  canvas: Canvas;
  own?: Canvas | PatchCanvas;
  patch: boolean;
  registry: NodeDefRegistry;
  official: (key: string) => boolean;
  blocked?: string;
}

const DATABASE = 'data/database';
const PORT = 'replication-out';
const inherited = 'Inherited from a base project';
const ambiguous = 'Ambiguous or unresolved binding';

function uniqueIndexes<T>(items: readonly T[], key: (item: T) => string) {
  const indices = new Map<string, number>();
  items.forEach((item, i) => {
    const id = key(item);
    indices.set(id, indices.has(id) ? -1 : i);
  });
  return indices;
}

export function previewPostgresCleanup({ file, canvas, own, patch, registry, official, blocked }: CleanupInput) {
  const pending: Retirement[] = [];
  const skipped: Retirement[] = [];
  const patches: Patch[] = [];
  const inversePatches: Patch[] = [];

  function record(item: Retirement, path: Patch['path'], problem?: string) {
    const reason = problem ?? blocked;
    if (reason) {
      skipped.push({ ...item, reason });
      return;
    }
    pending.push(item);
    patches.push({ op: 'remove', path });
    inversePatches.push({ op: 'add', path, value: item.value });
  }

  function definitionProblem(key: string) {
    const def = registry.resolve(key);
    if (!def || !official(key)) return 'Missing or shadowed job type';
    if ((compareSemVer(def.metadata.version, '2.0.0') ?? -1) < 0) return 'Older definition still in use';
  }

  const nodes = canvas.nodes ?? [];
  const localNodes = own?.nodes ?? [];
  const byId = uniqueIndexes(nodes, (n) => n.id);
  const localById = uniqueIndexes(localNodes, (n) => n.id);
  for (const node of nodes) {
    const index = localById.get(node.id) ?? -1;
    const local = localNodes[index];
    const unique = byId.get(node.id) !== -1 && localById.get(node.id) !== -1;
    let warnings: ReturnType<typeof validateNode> | undefined;
    for (const { type, args, job } of rolesOf(node)) {
      const fields = type === DATABASE ? ['engine', 'replicas', 'version'] : type === 'ai/vector-store' ? ['engine'] : [];
      if (!fields.some((field) => Object.hasOwn(args, field))) continue;
      warnings ??= validateNode(node, registry);
      for (const arg of fields) {
        if (!Object.hasOwn(args, arg) || registry.resolve(type)?.spec.args?.some((a) => a.name === arg)) continue;
        const path: Patch['path'] = ['nodes', index];
        let source = local && !('ref' in local) ? local.args : undefined;
        let problem = definitionProblem(type);
        const unknown = warnings.some((warning) => warning.code === 'INVALID_ARG' && warning.reason === 'unknown argument'
          && warning.arg === arg && warning.job === job?.name);
        if (!unique || !unknown) problem ??= ambiguous;
        if (job) {
          const jobs = local && !('ref' in local) ? local.jobs : undefined;
          const list = listEntries(jobs);
          const i = list.findIndex((j) => j.name === job.name && j.type === job.type);
          if (jobsOf(node).filter((j) => j.name === job.name).length !== 1) problem = ambiguous;
          path.push('jobs');
          if (!Array.isArray(jobs)) path.push('append');
          path.push(i);
          source = list[i]?.args;
        }
        if (!source || !Object.hasOwn(source, arg)) problem ??= inherited;
        else if (JSON.stringify(source[arg]) !== JSON.stringify(args[arg])
            || (!job && local && 'type' in local && local.type && 'type' in node && local.type !== node.type)) problem ??= ambiguous;
        record({ file, node: node.id, job: job?.name, field: 'args.' + arg, value: args[arg] }, [...path, 'args', arg], problem);
      }
    }
  }

  // An edge's endpoints are its identity. An enrichment or removal in a patch must
  // keep that identity to continue referring to the base edge.
  const hasOldPort = canvas.edges?.some((edge) => edge.from.port === PORT || edge.to.port === PORT);
  const edges = hasOldPort ? canvas.edges! : [];
  const localEdges = uniqueIndexes(hasOldPort ? own?.edges ?? [] : [], (edge) => edgeKeyOf(edge.from, edge.to));
  const candidates = edges.map((edge) => {
    const key = edgeKeyOf(edge.from, edge.to);
    const index = localEdges.get(key) ?? -1;
    const next = { ...edge };
    const removals: { item: Retirement; side: 'from' | 'to' }[] = [];
    for (const side of ['from', 'to'] as const) {
      const end = edge[side];
      if (end.port !== PORT) continue;
      const node = nodes[byId.get(end.node) ?? -1];
      const reach = node && endReach(node, end, registry);
      if (reach && (reach.kind === 'own' || reach.kind === 'job') && reach.type !== DATABASE) continue;
      if (registry.resolve(DATABASE)?.spec.ports?.some((p) => p.name === PORT)) continue;
      const job = reach?.kind === 'job' ? reach.job.name : end.job;
      const item = { file, node: end.node, job, edge: key, field: side + '.port', value: PORT };
      let reason = definitionProblem(DATABASE);
      if (!reach || reach.kind === 'job-missing' || reach.kind === 'job-unknown'
          || (job && jobsOf(node).filter((j) => j.name === job).length !== 1)
          || (reach.kind === 'job' && !end.job && !('ref' in node) && !registry.resolve(node.type))) reason = ambiguous;
      if (index < 0 || (patch && !own?.edges?.[index].add)) reason ??= inherited;
      if (reason) {
        skipped.push({ ...item, reason });
        continue;
      }
      next[side] = { ...end };
      delete next[side].port;
      removals.push({ item, side });
    }
    return { key, index, next: edgeKeyOf(next.from, next.to), removals };
  });
  const before = uniqueIndexes(candidates, (c) => c.key);
  const after = uniqueIndexes(candidates, (c) => c.next);
  for (const candidate of candidates) {
    if (!candidate.removals.length) continue;
    const collision = before.get(candidate.key) === -1 || before.has(candidate.next) || after.get(candidate.next) === -1;
    for (const { item, side } of candidate.removals) {
      record(item, ['edges', candidate.index, side, 'port'], collision ? 'Duplicate arrow' : undefined);
    }
  }
  return { pending, skipped, patches, inversePatches, data: own && patches.length ? applyPatches(own, patches) : own };
}
