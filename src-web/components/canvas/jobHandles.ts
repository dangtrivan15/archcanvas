import type { PortDef } from '@/types/nodeDefSchema';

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
