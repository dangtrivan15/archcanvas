import { hasNodeType, type Canvas } from '@/types';
import type { NodeDefRegistry } from '@/core/registry/core';
import { endReach, rolesOf } from '@/core/graph/jobs';
import { buildAdjacency } from './graph';
import { ALL_RULES } from './rules';
import type { RuleContext, Severity, Summary, ValidationFinding, ValidationReport, ValidationRule } from './types';

/** Build the shared `RuleContext` every rule folds over for a single run. */
export function buildRuleContext(
  canvas: Canvas,
  registry: NodeDefRegistry,
  canvasId: string,
): RuleContext {
  const allNodes = canvas.nodes ?? [];
  // A typeless patch entry has nothing for the rules to analyse.
  const inlineNodes = allNodes.filter(hasNodeType);
  const edges = canvas.edges ?? [];
  const nodeIds = new Set(allNodes.map((n) => n.id));
  const adjacency = buildAdjacency(edges, nodeIds);

  const reach: RuleContext['reach'] = (edge, side) => {
    const end = edge[side];
    const node = inlineNodes.find((n) => n.id === end.node);
    return node ? endReach(node, end, registry) : undefined;
  };

  return {
    canvasId,
    canvas,
    registry,
    inlineNodes,
    edges,
    resolve: (node) => registry.resolve(node.type),
    adjacency,
    roles: (node) =>
      rolesOf(node).flatMap((role) => {
        const def = registry.resolve(role.type);
        return def ? [{ def, args: role.args, job: role.job }] : [];
      }),
    reach,
    reached: (edge, side) => {
      const r = reach(edge, side);
      return r ? registry.resolve(r.type) : undefined;
    },
  };
}

function findingKey(f: ValidationFinding): string {
  return `${f.ruleId}|${f.nodeId ?? ''}|${f.message}`;
}

export const SEVERITY_ORDER: Record<Severity, number> = { error: 0, critical: 1, warning: 2, info: 3 };

export function emptySummary(): Summary {
  return { error: 0, critical: 0, warning: 0, info: 0, total: 0 };
}

/**
 * Validate a single canvas scope against the fixed rule set, producing a
 * deduplicated, severity-sorted report. Pure — no store/DOM/React dependency.
 */
export function validateArchitecture(
  canvas: Canvas,
  registry: NodeDefRegistry,
  opts?: { canvasId?: string; rules?: ValidationRule[] },
): ValidationReport {
  const canvasId = opts?.canvasId ?? canvas.id ?? '__root__';
  const rules = opts?.rules ?? ALL_RULES;

  const ctx = buildRuleContext(canvas, registry, canvasId);

  const seen = new Set<string>();
  const findings: ValidationFinding[] = [];
  for (const rule of rules) {
    for (const f of rule.evaluate(ctx)) {
      const key = findingKey(f);
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(f);
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  const summary = emptySummary();
  for (const f of findings) {
    summary[f.severity]++;
    summary.total++;
  }

  return { canvasId, findings, summary, ranAt: Date.now() };
}
