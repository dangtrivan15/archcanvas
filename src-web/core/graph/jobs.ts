import type { EdgeEndpoint, Node, NodeJob, PropertyMap } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import { parseTypeRef } from '@/core/registry/version';

export type Resolver = Pick<NodeDefRegistry, 'resolve'>;

/** What resolves types while none are loaded: nothing. */
export const NO_TYPES: Resolver = { resolve: () => undefined };

/** What an arrow end lands on: the node's own type, or one of its jobs. */
export type EndReach =
  | { kind: 'own'; type: string }
  | { kind: 'job'; type: string; job: NodeJob }
  | { kind: 'job-missing'; type: string }
  | { kind: 'job-unknown'; type: string; job: string };

/** One thing a node counts as: its own type, or one of its jobs. */
export interface Role {
  type: string;
  args: PropertyMap;
  job?: NodeJob;
}

const typeKeyOf = (type: string): string => parseTypeRef(type).typeKey;

/** A ref node, or a patch entry that names no type, has no type of its own. */
function ownTypeOf(node: Node): string | undefined {
  if ('ref' in node) return undefined;
  const type = (node as { type?: string }).type;
  return type ? typeKeyOf(type) : undefined;
}

export function jobsOf(node: Node): NodeJob[] {
  return 'ref' in node ? [] : (node.jobs ?? []);
}

export function endReach(node: Node, end: EdgeEndpoint, registry: Resolver): EndReach | undefined {
  const own = ownTypeOf(node);
  if (own === undefined) return undefined;
  const jobs = jobsOf(node);

  if (end.job !== undefined) {
    const named = jobs.find((j) => j.name === end.job);
    return named
      ? { kind: 'job', type: typeKeyOf(named.type), job: named }
      : { kind: 'job-unknown', type: own, job: end.job };
  }
  if (jobs.length === 0) return { kind: 'own', type: own };

  if (end.port !== undefined) {
    const ports = registry.resolve(own)?.spec.ports ?? [];
    if (ports.some((p) => p.name === end.port)) return { kind: 'own', type: own };
  }
  if (jobs.length === 1) return { kind: 'job', type: typeKeyOf(jobs[0].type), job: jobs[0] };
  return { kind: 'job-missing', type: own };
}

export function reachedDef(node: Node, end: EdgeEndpoint, registry: Resolver): NodeDef | undefined {
  const reach = endReach(node, end, registry);
  return reach ? registry.resolve(reach.type) : undefined;
}

export function rolesOf(node: Node): Role[] {
  const own = ownTypeOf(node);
  if (own === undefined) return [];
  return [
    { type: own, args: (node as { args?: PropertyMap }).args ?? {} },
    ...jobsOf(node).map((job) => ({ type: typeKeyOf(job.type), args: job.args ?? {}, job })),
  ];
}

export function implementsOf(def: NodeDef | undefined): string[] {
  return def?.spec.implements ?? [];
}

export function isStackType(def: NodeDef | undefined): boolean {
  return implementsOf(def).length > 0;
}

export function defaultJobOf(def: NodeDef): NodeJob | undefined {
  const first = implementsOf(def)[0];
  return first ? { type: first, name: first.split('/')[1] } : undefined;
}

export function jobLabel(job: NodeJob, registry: Resolver): string {
  const key = typeKeyOf(job.type);
  const typeName = registry.resolve(key)?.metadata.displayName ?? key;
  return `${typeName} · ${job.displayName ?? job.name}`;
}
