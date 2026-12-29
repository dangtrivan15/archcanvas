import { hasNodeType, type EdgeEndpoint, type Node } from '@/types';
import type { PortDef } from '@/types/nodeDefSchema';
import { jobsOf, type Resolver } from '@/core/graph/jobs';

/** One job's group on a node: its label and the ports its type declares, by direction. */
export interface JobGroupData {
  name: string;
  label: string;
  inbound: PortDef[];
  outbound: PortDef[];
}

const JOB_PREFIX = 'job:';

/**
 * The handle id a job group draws. A declared port is `job:<name>#<port>`; a direction with no
 * port gets `job:<name>:in` (target) or `job:<name>:out` (source).
 */
export function jobHandleId(job: string, type: 'source' | 'target', port?: string): string {
  if (port !== undefined) return `${JOB_PREFIX}${job}#${port}`;
  return `${JOB_PREFIX}${job}:${type === 'target' ? 'in' : 'out'}`;
}

/** The job a `job:` handle id names, or undefined for any other id. */
export function jobOfHandle(handleId: string | null | undefined): string | undefined {
  if (!handleId?.startsWith(JOB_PREFIX)) return undefined;
  const rest = handleId.slice(JOB_PREFIX.length);
  const cut = rest.search(/[:#]/);
  return cut > 0 ? rest.slice(0, cut) : undefined;
}

/**
 * The end an arrow drawn on `handleId` of `node` saves. Only a node with several jobs draws a group per
 * job, and no node-level handle: there a dot of its type's own port saves that port, the one way to say
 * the arrow is the type's own, and a group's dot saves its job. Own ports are matched first, so one named
 * like a group's handle is still the type's. Any other end saves only the node.
 */
export function drawnEnd(
  node: Node | undefined,
  nodeId: string,
  handleId: string | null | undefined,
  side: 'source' | 'target',
  registry: Resolver,
): EdgeEndpoint {
  if (!node || jobsOf(node).length < 2 || handleId == null) return { node: nodeId };
  const direction = side === 'source' ? 'outbound' : 'inbound';
  const own = hasNodeType(node) ? (registry.resolve(node.type)?.spec.ports ?? []) : [];
  if (own.some((p) => p.direction === direction && p.name === handleId)) return { node: nodeId, port: handleId };
  const job = jobOfHandle(handleId);
  return job ? { node: nodeId, job } : { node: nodeId };
}
