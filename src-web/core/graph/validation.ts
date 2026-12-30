import { hasNodeType, listEntries, type Node, type Edge, type Canvas, type PropertyMap } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import type { NodeDefRegistry } from '@/core/registry/core';
import type { EngineWarning } from './types';
import { endReach, implementsOf, isStackType, jobsOf, reachedDef } from './jobs';
import { parseTypeRef, parseSemVer, versionSatisfies, formatConstraint } from '@/core/registry/version';

function warningKey(w: EngineWarning): string {
  switch (w.code) {
    case 'UNKNOWN_NODE_TYPE': return `${w.code}|${w.type}`;
    case 'INVALID_ARG': return `${w.code}|${w.nodeId}|${w.job ?? ''}|${w.arg}`;
    case 'UNKNOWN_PORT': return `${w.code}|${w.nodeId}|${w.job ?? ''}|${w.port}`;
    case 'INVALID_PORT_DIRECTION': return `${w.code}|${w.nodeId}|${w.job ?? ''}|${w.port}`;
    case 'UNKNOWN_JOB_TYPE': return `${w.code}|${w.nodeId}|${w.job}|${w.type}`;
    case 'JOB_TYPE_NOT_ALLOWED': return `${w.code}|${w.nodeId}|${w.job}|${w.type}|${w.reason}`;
    case 'EDGE_JOB_MISSING': return `${w.code}|${w.nodeId}|${w.from}|${w.to}`;
    case 'EDGE_JOB_UNKNOWN': return `${w.code}|${w.nodeId}|${w.job}|${w.from}|${w.to}`;
    case 'ENTITY_UNREFERENCED': return `${w.code}|${w.name}`;
    case 'VERSION_MISMATCH': return `${w.code}|${w.nodeId}|${w.type}`;
  }
}

/** Checks an args map against a type's declared args; `job` names the job the args belong to. */
function argWarnings(
  nodeId: string,
  specArgs: NonNullable<NodeDef['spec']['args']>,
  args: PropertyMap,
  job?: string,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const at = job === undefined ? { nodeId } : { nodeId, job };

  const specArgNames = new Set(specArgs.map((a) => a.name));
  for (const argKey of Object.keys(args)) {
    if (!specArgNames.has(argKey)) {
      warnings.push({ code: 'INVALID_ARG', ...at, arg: argKey, reason: 'unknown argument' });
    }
  }

  for (const argDef of specArgs) {
    const value = args[argDef.name];

    if (argDef.required && value === undefined) {
      warnings.push({ code: 'INVALID_ARG', ...at, arg: argDef.name, reason: 'required argument missing' });
      continue;
    }

    if (
      value !== undefined &&
      argDef.type === 'enum' &&
      argDef.options &&
      !argDef.options.includes(String(value))
    ) {
      warnings.push({
        code: 'INVALID_ARG',
        ...at,
        arg: argDef.name,
        reason: `invalid enum value, expected one of [${argDef.options.join(', ')}]`,
      });
    }
  }

  return warnings;
}

/**
 * Validate a node against the NodeDef registry.
 * Returns warnings (never throws). Returns [] for ref nodes.
 */
export function validateNode(
  node: Node,
  registry: NodeDefRegistry,
): EngineWarning[] {
  // Ref nodes, and patch entries that only enrich a base node, have no type to validate against
  if (!hasNodeType(node)) return [];

  const warnings: EngineWarning[] = [];
  const nodeDef = registry.resolve(node.type);

  if (!nodeDef) {
    warnings.push({ code: 'UNKNOWN_NODE_TYPE', type: node.type });
    return warnings;
  }

  // Version constraint check
  const typeRef = parseTypeRef(node.type);
  if (typeRef.constraint) {
    const actual = parseSemVer(nodeDef.metadata.version);
    if (actual && !versionSatisfies(actual, typeRef.constraint)) {
      warnings.push({
        code: 'VERSION_MISMATCH',
        nodeId: node.id,
        type: node.type,
        constraint: formatConstraint(typeRef.constraint),
        actual: nodeDef.metadata.version,
      });
    }
  }

  warnings.push(...argWarnings(node.id, nodeDef.spec.args ?? [], node.args ?? {}));

  const allowed = new Set(implementsOf(nodeDef));
  for (const job of jobsOf(node)) {
    const jobKey = parseTypeRef(job.type).typeKey;
    const jobDef = registry.resolve(job.type);
    if (!jobDef) {
      warnings.push({ code: 'UNKNOWN_JOB_TYPE', nodeId: node.id, job: job.name, type: job.type });
    } else if (isStackType(jobDef)) {
      warnings.push({ code: 'JOB_TYPE_NOT_ALLOWED', nodeId: node.id, job: job.name, type: job.type, reason: 'stack-type' });
    } else if (!allowed.has(jobKey)) {
      warnings.push({ code: 'JOB_TYPE_NOT_ALLOWED', nodeId: node.id, job: job.name, type: job.type, reason: 'not-implemented' });
    } else {
      warnings.push(...argWarnings(node.id, jobDef.spec.args ?? [], job.args ?? {}, job.name));
    }
  }

  return warnings;
}

/**
 * Validate an edge's ports against the NodeDef registry.
 * Checks port existence and direction. Skips if node type is unknown.
 */
export function validateEdge(
  edge: Edge,
  canvas: Canvas,
  registry: NodeDefRegistry,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const nodes = canvas.nodes ?? [];

  const endpoints: Array<{
    endpoint: typeof edge.from;
    side: 'from' | 'to';
    expectedDirection: 'outbound' | 'inbound';
  }> = [
    { endpoint: edge.from, side: 'from', expectedDirection: 'outbound' },
    { endpoint: edge.to, side: 'to', expectedDirection: 'inbound' },
  ];

  for (const { endpoint, expectedDirection } of endpoints) {
    // Skip @ cross-scope references — cross-scope validation is not our concern
    if (endpoint.node.startsWith('@')) continue;

    const node = nodes.find((n) => n.id === endpoint.node);
    if (!node) continue;
    const at = { nodeId: endpoint.node, from: edge.from.node, to: edge.to.node };

    // A ref node, or a typeless one, has no jobs to name.
    if (!hasNodeType(node)) {
      if (endpoint.job !== undefined) warnings.push({ code: 'EDGE_JOB_UNKNOWN', ...at, job: endpoint.job });
      continue;
    }

    // An end whose job is missing or unknown has no type to check its port against.
    const reach = endReach(node, endpoint, registry);
    if (reach?.kind === 'job-missing') {
      warnings.push({ code: 'EDGE_JOB_MISSING', ...at });
      continue;
    }
    if (reach?.kind === 'job-unknown') {
      warnings.push({ code: 'EDGE_JOB_UNKNOWN', ...at, job: reach.job });
      continue;
    }

    if (!endpoint.port) continue;

    const reachedJob = reach?.kind === 'job' ? { job: reach.job.name } : {};
    const nodeDef = reachedDef(node, endpoint, registry);
    if (!nodeDef) continue;

    const ports = nodeDef.spec.ports ?? [];
    const portDef = ports.find((p) => p.name === endpoint.port);

    if (!portDef) {
      warnings.push({ code: 'UNKNOWN_PORT', nodeId: endpoint.node, ...reachedJob, port: endpoint.port });
      continue;
    }

    if (portDef.direction !== expectedDirection) {
      warnings.push({
        code: 'INVALID_PORT_DIRECTION',
        nodeId: endpoint.node,
        ...reachedJob,
        port: endpoint.port,
        expected: expectedDirection,
      });
    }
  }

  return warnings;
}

/**
 * Bulk-validate an entire canvas: all nodes, all edges, plus unreferenced entities.
 * Returns deduplicated warnings.
 */
export function validateCanvas(
  canvas: Canvas,
  registry: NodeDefRegistry,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];

  // Validate all inline nodes
  for (const node of canvas.nodes ?? []) {
    warnings.push(...validateNode(node, registry));
  }

  // Validate all edges
  for (const edge of canvas.edges ?? []) {
    warnings.push(...validateEdge(edge, canvas, registry));
  }

  // Check for unreferenced entities
  const referencedEntities = new Set<string>();
  for (const edge of canvas.edges ?? []) {
    for (const entityName of listEntries(edge.entities)) {
      referencedEntities.add(entityName);
    }
  }

  for (const entity of canvas.entities ?? []) {
    if (!referencedEntities.has(entity.name)) {
      warnings.push({ code: 'ENTITY_UNREFERENCED', name: entity.name });
    }
  }

  // Deduplicate by canonical key (exhaustive switch ensures new codes are handled)
  const seen = new Set<string>();
  return warnings.filter((w) => {
    const key = warningKey(w);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
