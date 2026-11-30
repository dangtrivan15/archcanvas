import { describe, it, expect } from 'vitest';
import { buildZoneTree } from '@/core/overlay/zones';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';

function dep(raw: Record<string, unknown>): LoadedDeployment {
  return {
    name: 'prod',
    filePath: '.archcanvas/deployments/prod.yaml',
    data: Deployment.parse({ kind: 'Deployment', apiVersion: 'v1', ...raw }),
  };
}

const CLUSTER = {
  trustLevels: ['tenant', 'platform'],
  zones: [
    {
      id: 'cluster',
      zones: [
        {
          id: 'platform',
          trust: 'platform',
          place: ['main:api'],
          zones: [{ id: 'batch' }],
        },
        { id: 'tenant', trust: 'tenant', enforcedBy: [{ kind: 'np' }] },
      ],
    },
  ],
};

describe('buildZoneTree', () => {
  it('paths join ids with /', () => {
    const { tree, findings } = buildZoneTree(dep(CLUSTER));
    expect(findings).toEqual([]);
    expect([...tree.byPath.keys()]).toEqual([
      'cluster',
      'cluster/platform',
      'cluster/platform/batch',
      'cluster/tenant',
    ]);
    const e = tree.byPath.get('cluster/platform/batch')!;
    expect(e).toMatchObject({ id: 'batch', parentPath: 'cluster/platform', depth: 2 });
    expect(tree.byId.get('tenant')!.path).toBe('cluster/tenant');
    expect(tree.byPath.get('cluster')!.parentPath).toBeUndefined();
    expect(tree.byPath.get('cluster/platform')!.place).toEqual(['main:api']);
    expect(tree.byPath.get('cluster/platform')!.enforcedBy).toEqual([]);
  });

  it('ancestorsOrSelf lists self first', () => {
    const { tree } = buildZoneTree(dep(CLUSTER));
    expect(tree.ancestorsOrSelf('cluster/platform/batch').map((z) => z.id)).toEqual([
      'batch',
      'platform',
      'cluster',
    ]);
    expect(tree.ancestorsOrSelf('nope')).toEqual([]);
  });

  it('trustZoneOf a trust-less sub-zone returns the parent trust zone', () => {
    const { tree } = buildZoneTree(dep(CLUSTER));
    expect(tree.trustZoneOf('cluster/platform/batch')!.id).toBe('platform');
    expect(tree.trustZoneOf('cluster')).toBeUndefined();
  });

  it('levelOf indexes trustLevels, -1 if undeclared', () => {
    const { tree } = buildZoneTree(dep(CLUSTER));
    expect(tree.levelOf('tenant')).toBe(0);
    expect(tree.levelOf('platform')).toBe(1);
    expect(tree.levelOf('x')).toBe(-1);
  });

  it('zone-duplicate (error), the first wins', () => {
    const { tree, findings } = buildZoneTree(
      dep({ zones: [{ id: 'a', trust: 't' }, { id: 'b', zones: [{ id: 'a' }] }] }),
    );
    const f = findings.filter((x) => x.ruleId === 'zone-duplicate');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      severity: 'error',
      source: 'integrity',
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
      canvasId: '__root__',
    });
    expect(tree.byId.get('a')!.path).toBe('a');
  });

  it('zone-unknown for a bad default', () => {
    const { findings } = buildZoneTree(dep({ ...CLUSTER, default: 'ghost' }));
    expect(findings.map((f) => f.ruleId)).toEqual(['zone-unknown']);
    expect(findings[0].severity).toBe('error');
  });

  it('a valid default is fine', () => {
    expect(buildZoneTree(dep({ ...CLUSTER, default: 'platform' })).findings).toEqual([]);
  });

  it('trust-level-undeclared', () => {
    const { findings } = buildZoneTree(
      dep({ trustLevels: ['low'], zones: [{ id: 'a', trust: 'high' }] }),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['trust-level-undeclared']);
    expect(findings[0].severity).toBe('error');
  });

  it('usesTrust is false when no zone sets trust', () => {
    expect(buildZoneTree(dep({ zones: [{ id: 'a' }] })).tree.usesTrust).toBe(false);
    expect(buildZoneTree(dep(CLUSTER)).tree.usesTrust).toBe(true);
  });

  it("zone-unknown for an acceptsFrom id that doesn't exist", () => {
    const { findings } = buildZoneTree(
      dep({ zones: [{ id: 'a', acceptsFrom: ['ghost'] }] }),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['zone-unknown']);
  });

  it('carries decision and acceptsFrom on entries', () => {
    const { tree } = buildZoneTree(
      dep({ zones: [{ id: 'a', decision: 'docs/x.md', acceptsFrom: ['a'] }] }),
    );
    expect(tree.byId.get('a')).toMatchObject({ decision: 'docs/x.md', acceptsFrom: ['a'] });
  });
});

describe('admits', () => {
  const tree = (extra: Record<string, unknown> = {}) =>
    buildZoneTree(
      dep({
        trustLevels: ['tenant', 'platform'],
        zones: [
          {
            id: 'cluster',
            zones: [
              {
                id: 'platform',
                trust: 'platform',
                ...extra,
                zones: [{ id: 'sub' }, { id: 'inner-tenant', trust: 'tenant' }],
              },
              { id: 'tenant', trust: 'tenant', zones: [{ id: 'pod' }] },
              { id: 'other', trust: 'platform' },
            ],
          },
        ],
      }),
    ).tree;

  it('no rule → true', () => {
    expect(tree().admits('cluster/platform', 'cluster/tenant')).toBe(true);
  });

  it('same trust domain → true, including a non-trust sub-zone source', () => {
    const t = tree({ acceptsFrom: ['other'] });
    expect(t.admits('cluster/platform', 'cluster/platform/sub')).toBe(true);
    expect(t.admits('cluster/platform/sub', 'cluster/platform')).toBe(true);
  });

  it('a listed ancestor admits its sub-zones', () => {
    const t = tree({ acceptsFrom: ['tenant'] });
    expect(t.admits('cluster/platform', 'cluster/tenant/pod')).toBe(true);
    expect(t.admits('cluster/platform', 'cluster/tenant')).toBe(true);
  });

  it('a denied zone → false', () => {
    const t = tree({ acceptsFrom: ['platform'] });
    expect(t.admits('cluster/platform', 'cluster/tenant')).toBe(false);
    expect(t.admits('cluster/platform', 'cluster/tenant/pod')).toBe(false);
  });

  it('a nested lower-trust zone not listed → false', () => {
    const t = tree({ acceptsFrom: ['other'] });
    expect(t.admits('cluster/platform', 'cluster/platform/inner-tenant')).toBe(false);
  });

  it('unknown paths: unknown target has no rule → true; unknown source is denied when a rule exists', () => {
    const t = tree({ acceptsFrom: ['platform'] });
    expect(t.admits('nope', 'cluster/tenant')).toBe(true);
    expect(t.admits('cluster/platform', 'nope')).toBe(false);
  });
});

describe('admits: trust boundaries between a listed zone and the source', () => {
  const build = (acceptsFrom: string[]) =>
    buildZoneTree(
      dep({
        trustLevels: ['tenant', 'operator', 'platform'],
        zones: [
          {
            id: 'operator',
            trust: 'operator',
            acceptsFrom,
            zones: [{ id: 'svc' }, { id: 'agent-pods', trust: 'tenant' }],
          },
        ],
      }),
    ).tree;

  it('same trust domain, non-trust sub-zone source → true', () => {
    expect(build(['operator']).admits('operator', 'operator/svc')).toBe(true);
  });

  it('a zone that lists itself does not admit a lower-trust zone nested inside it', () => {
    expect(build(['operator']).admits('operator', 'operator/agent-pods')).toBe(false);
  });

  it('listing the nested trust zone too admits it', () => {
    expect(build(['operator', 'agent-pods']).admits('operator', 'operator/agent-pods')).toBe(true);
  });

  it('listing a trust-less parent does not admit a trust zone below it; listing the trust zone does', () => {
    const mk = (acceptsFrom: string[]) =>
      buildZoneTree(
        dep({
          trustLevels: ['tenant', 'platform'],
          zones: [
            { id: 'platform', trust: 'platform', acceptsFrom },
            { id: 'cluster', zones: [{ id: 'tenant', trust: 'tenant' }] },
          ],
        }),
      ).tree;
    expect(mk(['cluster']).admits('platform', 'cluster/tenant')).toBe(false);
    expect(mk(['tenant']).admits('platform', 'cluster/tenant')).toBe(true);
  });
});

describe('admits: everything not listed is denied', () => {
  const t = buildZoneTree(
    dep({
      trustLevels: ['platform'],
      zones: [
        {
          id: 'platform',
          trust: 'platform',
          zones: [{ id: 'web' }, { id: 'worker' }, { id: 'db', acceptsFrom: ['web'], zones: [{ id: 'replica' }] }],
        },
      ],
    }),
  ).tree;

  it('a sibling in the same trust domain is denied unless listed', () => {
    expect(t.admits('platform/db', 'platform/web')).toBe(true);
    expect(t.admits('platform/db', 'platform/worker')).toBe(false);
  });

  it('the parent zone is denied unless listed', () => {
    expect(t.admits('platform/db', 'platform')).toBe(false);
  });

  it('the zone admits itself and its own sub-zones', () => {
    expect(t.admits('platform/db', 'platform/db')).toBe(true);
    expect(t.admits('platform/db', 'platform/db/replica')).toBe(true);
  });
});
