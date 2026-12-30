import { describe, it, expect } from 'vitest';
import type { NodeDef } from '@/types/nodeDefSchema';
import { buildRuleContext } from '@/core/validation/engine';
import {
  databaseBackupRule,
  healthCheckRule,
  publicExposureRule,
  circularDependencyRule,
  orphanNodeRule,
  missingObservabilityRule,
  reviewHintsRule,
} from '@/core/validation/rules';
import { stackRegistry } from '../../../helpers/stackTypes';
import { makeCanvas, makeNode, makeEdge, registryWith, serviceNodeDef } from '../../../core/graph/helpers';

function def(overrides: {
  namespace: string;
  name: string;
  tags?: string[];
  ports?: NodeDef['spec']['ports'];
  reviewHints?: string[];
}): NodeDef {
  return {
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: {
      name: overrides.name,
      namespace: overrides.namespace,
      version: '1.0.0',
      displayName: overrides.name,
      description: `A ${overrides.name}`,
      icon: 'box',
      tags: overrides.tags,
      shape: 'rectangle',
    },
    spec: {
      ports: overrides.ports,
      ai: overrides.reviewHints ? { reviewHints: overrides.reviewHints } : undefined,
    },
  };
}

const databaseDef = def({ namespace: 'data', name: 'database', tags: ['storage', 'persistence'] });
const objectStorageDef = def({ namespace: 'data', name: 'object-storage', tags: ['storage', 'blob', 'files'] });
const gatewayDef = def({ namespace: 'network', name: 'api-gateway' });
const wafDef = def({ namespace: 'security', name: 'waf' });
const authProviderDef = def({ namespace: 'security', name: 'auth-provider' });
const clientDef = def({ namespace: 'client', name: 'web-app' });
const loggingDef = def({ namespace: 'observability', name: 'logging' });
const workerDef = def({ namespace: 'compute', name: 'worker' });

describe('databaseBackupRule', () => {
  it('flags a database with no replicas and no backup target', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'db-a', type: 'data/database', args: { replicas: 0 } })],
      edges: [],
    });
    const registry = registryWith(['data/database', databaseDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = databaseBackupRule.evaluate(ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'db-no-backup', severity: 'warning', nodeId: 'db-a' });
  });

  it('does not flag a database with replicas >= 1', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'db-a', type: 'data/database', args: { replicas: 1 } })],
      edges: [],
    });
    const registry = registryWith(['data/database', databaseDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(databaseBackupRule.evaluate(ctx)).toHaveLength(0);
  });

  it('does not flag a database with a backup (object-storage) edge', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'db-a', type: 'data/database', args: { replicas: 0 } }),
        makeNode({ id: 'os-a', type: 'data/object-storage' }),
      ],
      edges: [makeEdge({ from: { node: 'db-a' }, to: { node: 'os-a' } })],
    });
    const registry = registryWith(['data/database', databaseDef], ['data/object-storage', objectStorageDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(databaseBackupRule.evaluate(ctx)).toHaveLength(0);
  });

  it('does not misclassify a data/object-storage node as a database via its `storage` tag', () => {
    // Regression: object-storage carries a `storage` tag but NOT `persistence`;
    // the rule's tag fallback is `persistence`-only, so the backup target itself
    // must never be flagged as needing a backup.
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'os-a', type: 'data/object-storage' })],
      edges: [],
    });
    const registry = registryWith(['data/object-storage', objectStorageDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(databaseBackupRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('healthCheckRule', () => {
  it('flags a service with no health port and no health edge', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'svc-a', type: 'compute/service' })], edges: [] });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = healthCheckRule.evaluate(ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'service-no-healthcheck', severity: 'info', nodeId: 'svc-a' });
  });

  it('does not flag a service with a health-check edge', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'svc-a', type: 'compute/service' }), makeNode({ id: 'mon-a', type: 'compute/worker' })],
      edges: [makeEdge({ from: { node: 'mon-a' }, to: { node: 'svc-a', port: 'healthz' } })],
    });
    const registry = registryWith(['compute/service', serviceNodeDef], ['compute/worker', workerDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(healthCheckRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('publicExposureRule', () => {
  it('flags a client→service edge with no WAF/auth as critical', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'web-a', type: 'client/web-app' }), makeNode({ id: 'svc-a', type: 'compute/service' })],
      edges: [makeEdge({ from: { node: 'web-a' }, to: { node: 'svc-a' } })],
    });
    const registry = registryWith(['client/web-app', clientDef], ['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = publicExposureRule.evaluate(ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'public-no-waf-auth', severity: 'critical', nodeId: 'svc-a' });
  });

  it('does not flag when an auth-provider neighbor is present', () => {
    const canvas = makeCanvas({
      nodes: [
        makeNode({ id: 'web-a', type: 'client/web-app' }),
        makeNode({ id: 'svc-a', type: 'compute/service' }),
        makeNode({ id: 'auth-a', type: 'security/auth-provider' }),
      ],
      edges: [
        makeEdge({ from: { node: 'web-a' }, to: { node: 'svc-a' } }),
        makeEdge({ from: { node: 'svc-a' }, to: { node: 'auth-a' } }),
      ],
    });
    const registry = registryWith(
      ['client/web-app', clientDef],
      ['compute/service', serviceNodeDef],
      ['security/auth-provider', authProviderDef],
    );
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(publicExposureRule.evaluate(ctx)).toHaveLength(0);
  });

  it('treats a gateway/lb/cdn node as public-facing even with no client edge', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'gw-a', type: 'network/api-gateway' })], edges: [] });
    const registry = registryWith(['network/api-gateway', gatewayDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(publicExposureRule.evaluate(ctx)).toHaveLength(1);
  });

  it('does not flag a gateway protected by a WAF neighbor', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'gw-a', type: 'network/api-gateway' }), makeNode({ id: 'waf-a', type: 'security/waf' })],
      edges: [makeEdge({ from: { node: 'waf-a' }, to: { node: 'gw-a' } })],
    });
    const registry = registryWith(['network/api-gateway', gatewayDef], ['security/waf', wafDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(publicExposureRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('circularDependencyRule', () => {
  it('emits exactly one finding for a genuine directed cycle', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' }), makeNode({ id: 'c' })],
      edges: [
        makeEdge({ from: { node: 'a' }, to: { node: 'b' } }),
        makeEdge({ from: { node: 'b' }, to: { node: 'c' } }),
        makeEdge({ from: { node: 'c' }, to: { node: 'a' } }),
      ],
    });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = circularDependencyRule.evaluate(ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'circular-dependency', severity: 'warning' });
    expect(findings[0].relatedNodeIds).toHaveLength(3);
  });

  it('emits nothing for a DAG', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      edges: [makeEdge({ from: { node: 'a' }, to: { node: 'b' } })],
    });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(circularDependencyRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('circularDependencyRule: callback edges', () => {
  const cb = (from: string, to: string) => makeEdge({ from: { node: from }, to: { node: to }, callback: true });
  const plain = (from: string, to: string) => makeEdge({ from: { node: from }, to: { node: to } });
  const run = (nodes: string[], edges: ReturnType<typeof makeEdge>[]) =>
    circularDependencyRule.evaluate(
      buildRuleContext(
        makeCanvas({ nodes: nodes.map((id) => makeNode({ id })), edges }),
        registryWith(['compute/service', serviceNodeDef]),
        '__root__',
      ),
    );

  it('a 2-cycle whose return edge is a callback is not a cycle', () => {
    expect(run(['a', 'b'], [plain('a', 'b'), cb('b', 'a')])).toHaveLength(0);
  });

  it('a 3-cycle with one callback edge is not a cycle', () => {
    expect(run(['a', 'b', 'c'], [plain('a', 'b'), plain('b', 'c'), cb('c', 'a')])).toHaveLength(0);
  });

  it('a 3-cycle without a callback edge is flagged with the callback hint', () => {
    const findings = run(['a', 'b', 'c'], [plain('a', 'b'), plain('b', 'c'), plain('c', 'a')]);
    expect(findings).toHaveLength(1);
    expect(findings[0].suggestion).toBe(
      'Break the cycle by removing or inverting one of the edges in the path. If one edge is the reply to a request going the other way (a webhook or callback), mark it callback: true instead.',
    );
  });

  it('a node whose only edge is a callback is not an orphan', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'w' }), makeNode({ id: 'x' }), makeNode({ id: 'y' })], edges: [cb('w', 'x'), plain('x', 'y')] });
    const ctx = buildRuleContext(canvas, registryWith(['compute/service', serviceNodeDef]), '__root__');
    expect(orphanNodeRule.evaluate(ctx).filter((f) => f.nodeId === 'w')).toHaveLength(0);
  });
});

describe('orphanNodeRule', () => {
  it('flags a node with no connections', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      edges: [],
    });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = orphanNodeRule.evaluate(ctx);
    expect(findings.map((f) => f.nodeId).sort()).toEqual(['a', 'b']);
  });

  it('does not flag a zone (contains or trust), but still flags a plain node', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'a' }), makeNode({ id: 'z1', contains: ['a'] }), makeNode({ id: 'z2', trust: 'low' }), makeNode({ id: 'p' })],
      edges: [],
    });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const findings = orphanNodeRule.evaluate(buildRuleContext(canvas, registry, '__root__'));
    expect(findings.map((f) => f.nodeId).sort()).toEqual(['a', 'p']);
  });

  it('does not flag when it is the only node on the canvas', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'a' })], edges: [] });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(orphanNodeRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('missingObservabilityRule', () => {
  it('flags a service with no connected observability node', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'svc-a', type: 'compute/service' })], edges: [] });
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = missingObservabilityRule.evaluate(ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'missing-observability', severity: 'info', nodeId: 'svc-a' });
  });

  it('does not flag when connected to a logging node', () => {
    const canvas = makeCanvas({
      nodes: [makeNode({ id: 'svc-a', type: 'compute/service' }), makeNode({ id: 'log-a', type: 'observability/logging' })],
      edges: [makeEdge({ from: { node: 'svc-a' }, to: { node: 'log-a' } })],
    });
    const registry = registryWith(['compute/service', serviceNodeDef], ['observability/logging', loggingDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(missingObservabilityRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('reviewHintsRule', () => {
  it('emits one finding per authored reviewHint', () => {
    const hintedDef = def({ namespace: 'compute', name: 'service', reviewHints: ['Consider rate limiting.', 'Add retries with backoff.'] });
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'svc-a', type: 'compute/service' })], edges: [] });
    const registry = registryWith(['compute/service', hintedDef]);
    const ctx = buildRuleContext(canvas, registry, '__root__');
    const findings = reviewHintsRule.evaluate(ctx);
    expect(findings).toHaveLength(2);
    expect(findings.every((f) => f.source === 'review-hint' && f.severity === 'info')).toBe(true);
    expect(findings.map((f) => f.message)).toEqual(['Consider rate limiting.', 'Add retries with backoff.']);
  });

  it('emits nothing for an unknown node type', () => {
    const canvas = makeCanvas({ nodes: [makeNode({ id: 'x', type: 'compute/service' })], edges: [] });
    const registry = registryWith();
    const ctx = buildRuleContext(canvas, registry, '__root__');
    expect(reviewHintsRule.evaluate(ctx)).toHaveLength(0);
  });
});

describe('rules count a node\'s jobs', () => {
  const stack = (extra: Record<string, unknown> = {}) =>
    makeNode({
      id: 'pg',
      type: 'test-stack/server',
      displayName: 'PG',
      jobs: [
        { name: 'orders-db', type: 'data/database', ...extra },
        { name: 'embeddings', type: 'ai/vector-store' },
        { name: 'auth', type: 'security/auth-provider' },
      ],
    });
  const run = (rule: { evaluate: (c: ReturnType<typeof buildRuleContext>) => unknown[] }, nodes: ReturnType<typeof makeNode>[], edges: ReturnType<typeof makeEdge>[] = []) =>
    rule.evaluate(buildRuleContext(makeCanvas({ nodes, edges }), stackRegistry(), '__root__')) as {
      message: string; title: string; nodeId?: string;
    }[];

  it("a stack's database job without replicas gives db-no-backup naming the job", () => {
    const findings = run(databaseBackupRule, [stack()]);
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toBe("'PG' job 'Database · orders-db' has no read replica and no backup target.");
    expect(findings[0].nodeId).toBe('pg');
  });

  it('a database job with replicas: 1 in its args gives none', () => {
    expect(run(databaseBackupRule, [stack({ args: { replicas: 1 } })])).toHaveLength(0);
  });

  it('replicas are read per job: a sibling database job without replicas still fires', () => {
    const node = makeNode({
      id: 'pg',
      type: 'test-stack/server',
      displayName: 'PG',
      jobs: [
        { name: 'orders-db', type: 'data/database', args: { replicas: 1 } },
        { name: 'audit-db', type: 'data/database' },
      ],
    });
    const findings = run(databaseBackupRule, [node]);
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toBe("'PG' job 'Database · audit-db' has no read replica and no backup target.");
  });

  it("an arrow that reaches another job is not the database job's backup, one that reaches it is", () => {
    const store = makeNode({ id: 'bucket', type: 'data/object-storage' });
    const other = makeEdge({ from: { node: 'pg', job: 'embeddings' }, to: { node: 'bucket' } });
    const own = makeEdge({ from: { node: 'pg', job: 'orders-db' }, to: { node: 'bucket' } });
    expect(run(databaseBackupRule, [stack(), store], [other])).toHaveLength(1);
    expect(run(databaseBackupRule, [stack(), store], [own])).toHaveLength(0);
  });

  it("an arrow from the stack's own backup port to object storage is every job's backup", () => {
    const store = makeNode({ id: 'bucket', type: 'data/object-storage' });
    const edge = makeEdge({ from: { node: 'pg', port: 'backup-out' }, to: { node: 'bucket' } });
    expect(run(databaseBackupRule, [stack(), store], [edge])).toHaveLength(0);
  });

  it('an arrow into a stack\'s auth job protects a public entry point; one into its database job does not', () => {
    const gw = makeNode({ id: 'gw', type: 'network/api-gateway' });
    const toAuth = makeEdge({ from: { node: 'gw' }, to: { node: 'pg', job: 'auth' } });
    const toDb = makeEdge({ from: { node: 'gw' }, to: { node: 'pg', job: 'orders-db' } });
    expect(run(publicExposureRule, [gw, stack()], [toAuth])).toHaveLength(0);
    expect(run(publicExposureRule, [gw, stack()], [toDb])).toHaveLength(1);
  });

  it("a job's review hints are surfaced, and the stack type's own too", () => {
    const findings = run(reviewHintsRule, [stack()]);
    expect(findings.map((f) => f.message)).toContain('Stack hint');
    expect(findings.some((f) => f.title === 'Test Stack Server')).toBe(true);
    expect(findings).toContainEqual(
      expect.objectContaining({
        title: 'Database',
        message: 'Verify that replicas > 0 when high-availability is required.',
      }),
    );
  });
});
