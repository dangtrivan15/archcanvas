import type { Canvas, InlineNode, Edge, NodeJob, PropertyMap } from '@/types';
import type { EndReach } from '@/core/graph/jobs';
import type { NodeDefRegistry } from '@/core/registry/core';
import type { NodeDef } from '@/types/nodeDefSchema';

/**
 * Finding severity, ordered most to least severe. `error` marks project
 * integrity failures (broken files, unresolved references); `critical`,
 * `warning` and `info` are architecture design-review levels. Distinct from the
 * schema validator's `EngineWarning` (core/graph/validation.ts), which has no
 * severity.
 */
export type Severity = 'error' | 'critical' | 'warning' | 'info';

/** Per-severity finding counts plus a total. */
export type Summary = Record<Severity, number> & { total: number };

/** A single architectural finding surfaced by the validation engine. */
export interface ValidationFinding {
  /** Stable rule identifier, e.g. 'db-no-backup'. */
  ruleId: string;
  severity: Severity;
  title: string;
  message: string;
  /** Canvas scope this finding was produced against. */
  canvasId: string;
  /** The primary node this finding targets, if any. */
  nodeId?: string;
  /** The edge this finding targets, if any (format: "from→to"). */
  edgeKey?: string;
  /** Additional related node ids (e.g. every member of a cycle). */
  relatedNodeIds?: string[];
  /** Optional actionable suggestion text. */
  suggestion?: string;
  /** Repo-relative path of the file this finding targets, if any. */
  file?: string;
  /** Address of the node this finding targets, if any. */
  address?: string;
  /**
   * Set when `file` is in a base project: the name the project extending it gave
   * it under `projects:`. Absent for the opened project's own files.
   */
  project?: string;
  /** Built-in rule, authored NodeDef review hint, or a project integrity check. */
  source: 'builtin-rule' | 'review-hint' | 'integrity';
}

/** Aggregated result of a single validation run against one canvas scope. */
export interface ValidationReport {
  canvasId: string;
  findings: ValidationFinding[];
  summary: Summary;
  ranAt: number;
}

/** Precomputed context shared by every rule during a single validation run. */
export interface RuleContext {
  canvasId: string;
  canvas: Canvas;
  registry: NodeDefRegistry;
  inlineNodes: InlineNode[];
  edges: Edge[];
  resolve(node: InlineNode): NodeDef | undefined;
  adjacency: Map<string, { out: string[]; in: string[] }>;
  /** What a node counts as: its own type, then each job it does. Unresolved roles are left out. */
  roles(node: InlineNode): { def: NodeDef; args: PropertyMap; job?: NodeJob }[];
  /** The type an arrow end reaches: the job it names, or the node's own type. */
  reached(edge: Edge, side: 'from' | 'to'): NodeDef | undefined;
  /** What an arrow end lands on, with how it got there. */
  reach(edge: Edge, side: 'from' | 'to'): EndReach | undefined;
}

/** A single independently-testable validation rule. */
export interface ValidationRule {
  id: string;
  description: string;
  evaluate(ctx: RuleContext): ValidationFinding[];
}
