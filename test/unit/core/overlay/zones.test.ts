import { describe, it, expect } from 'vitest';
import { buildDeploymentZoneTree, buildZoneTree } from '@/core/overlay/zones';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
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

describe('buildDeploymentZoneTree', () => {
  it('paths join ids with /', () => {
    const { tree, findings } = buildDeploymentZoneTree(dep(CLUSTER));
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
    const { tree } = buildDeploymentZoneTree(dep(CLUSTER));
    expect(tree.ancestorsOrSelf('cluster/platform/batch').map((z) => z.id)).toEqual([
      'batch',
      'platform',
      'cluster',
    ]);
    expect(tree.ancestorsOrSelf('nope')).toEqual([]);
  });

  it('trustZoneOf a trust-less sub-zone returns the parent trust zone', () => {
    const { tree } = buildDeploymentZoneTree(dep(CLUSTER));
    expect(tree.trustZoneOf('cluster/platform/batch')!.id).toBe('platform');
    expect(tree.trustZoneOf('cluster')).toBeUndefined();
  });

  it('levelOf indexes trustLevels, -1 if undeclared', () => {
    const { tree } = buildDeploymentZoneTree(dep(CLUSTER));
    expect(tree.levelOf('tenant')).toBe(0);
    expect(tree.levelOf('platform')).toBe(1);
    expect(tree.levelOf('x')).toBe(-1);
  });

  it('zone-duplicate (error), the first wins', () => {
    const { tree, findings } = buildDeploymentZoneTree(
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
    const { findings } = buildDeploymentZoneTree(dep({ ...CLUSTER, default: 'ghost' }));
    expect(findings.map((f) => f.ruleId)).toEqual(['zone-unknown']);
    expect(findings[0].severity).toBe('error');
  });

  it('a valid default is fine', () => {
    expect(buildDeploymentZoneTree(dep({ ...CLUSTER, default: 'platform' })).findings).toEqual([]);
  });

  it('trust-level-undeclared', () => {
    const { findings } = buildDeploymentZoneTree(
      dep({ trustLevels: ['low'], zones: [{ id: 'a', trust: 'high' }] }),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['trust-level-undeclared']);
    expect(findings[0].severity).toBe('error');
  });

  it('usesTrust is false when no zone sets trust', () => {
    expect(buildDeploymentZoneTree(dep({ zones: [{ id: 'a' }] })).tree.usesTrust).toBe(false);
    expect(buildDeploymentZoneTree(dep(CLUSTER)).tree.usesTrust).toBe(true);
  });

  it("zone-unknown for an acceptsFrom id that doesn't exist", () => {
    const { findings } = buildDeploymentZoneTree(
      dep({ zones: [{ id: 'a', acceptsFrom: ['ghost'] }] }),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['zone-unknown']);
  });

  it('carries decision and acceptsFrom on entries', () => {
    const { tree } = buildDeploymentZoneTree(
      dep({ zones: [{ id: 'a', decision: 'docs/x.md', acceptsFrom: ['a'] }] }),
    );
    expect(tree.byId.get('a')).toMatchObject({ decision: 'docs/x.md', acceptsFrom: ['a'] });
  });
});

describe('admits', () => {
  const tree = (extra: Record<string, unknown> = {}) =>
    buildDeploymentZoneTree(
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
    buildDeploymentZoneTree(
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
      buildDeploymentZoneTree(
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
  const t = buildDeploymentZoneTree(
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


// ---------------------------------------------------------------------------
// buildZoneTree: zones from containment in the resolved view.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const yaml = (d: Record<string, unknown>) => serializeCanvas(d as any);

async function zonesOf(files: Record<string, Record<string, unknown>>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`.archcanvas/${p}`, yaml(d)])));
  const view = await loadResolvedProject(fs, null, new Map());
  const index = buildProjectIndex(view.project);
  return buildZoneTree(index, view.project.root.data, view.project.root.filePath);
}

const svc = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'compute/service', ...extra });
const zone = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'zone/namespace', ...extra });
const main = (nodes: unknown[], extra: Record<string, unknown> = {}) => ({
  'main.yaml': { project: { name: 'T' }, nodes, ...extra },
});

/** Flattens a nested deployment-style zone spec into zone nodes that list their children. */
function nodesFromSpec(zones: Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (z: Record<string, unknown>) => {
    const { zones: kids, ...rest } = z as { zones?: Record<string, unknown>[] } & Record<string, unknown>;
    out.push(zone(String(z.id), { ...rest, contains: (kids ?? []).map((k) => String(k.id)) }));
    (kids ?? []).forEach(walk);
  };
  zones.forEach(walk);
  return out;
}

async function specTree(trustLevels: string[], zones: Record<string, unknown>[]) {
  return (await zonesOf(main(nodesFromSpec(zones), { trustLevels }))).tree;
}

describe('buildZoneTree: zones from containment', () => {
  it('paths join ids with /, and entries carry address, canvas and holdsNodes', async () => {
    const { tree, findings } = await zonesOf(
      main([
        zone('cluster', { contains: ['platform', 'tenant'] }),
        zone('platform', { trust: 'platform', contains: ['api'] }),
        zone('tenant', { trust: 'tenant', enforcedBy: [{ kind: 'np' }] }),
        svc('api'),
      ], { trustLevels: ['tenant', 'platform'] }),
    );
    expect(findings).toEqual([]);
    expect([...tree.byPath.keys()]).toEqual(['cluster', 'cluster/platform', 'cluster/tenant']);
    expect(tree.byPath.get('cluster/platform')).toMatchObject({
      id: 'platform',
      address: 'main:platform',
      canvas: 'main',
      parentPath: 'cluster',
      depth: 1,
      holdsNodes: true,
    });
    expect(tree.byPath.get('cluster/tenant')).toMatchObject({ holdsNodes: false });
    expect(tree.byPath.get('cluster/tenant')!.enforcedBy).toEqual([{ kind: 'np' }]);
    expect(tree.byPath.get('cluster')!.parentPath).toBeUndefined();
    expect(tree.byId.get('tenant')!.path).toBe('cluster/tenant');
    expect(tree.usesTrust).toBe(true);
  });

  it('a zone with only trust (no contains) is a zone', async () => {
    const { tree } = await zonesOf(main([zone('host', { trust: 'local' }), svc('app')], { trustLevels: ['local'] }));
    expect([...tree.byPath.keys()]).toEqual(['host']);
    expect(tree.byPath.get('host')!.holdsNodes).toBe(false);
  });

  it('a zone with no trust anywhere leaves usesTrust false', async () => {
    const { tree } = await zonesOf(main([zone('a', { contains: ['b'] }), svc('b')]));
    expect(tree.usesTrust).toBe(false);
    expect(tree.byId.get('a')!.holdsNodes).toBe(true);
  });

  it('zones nested through contains: a zone listed by another is not top-level', async () => {
    const { tree } = await zonesOf(
      main([zone('outer', { contains: ['inner'] }), zone('inner', { contains: ['x'] }), svc('x')]),
    );
    expect(tree.byId.get('inner')).toMatchObject({ path: 'outer/inner', depth: 1 });
    expect(tree.byId.get('outer')!.holdsNodes).toBe(false);
    expect(tree.byId.get('inner')!.holdsNodes).toBe(true);
  });

  it('a zone on a subsystem canvas nests under the zone containing the ref node', async () => {
    const { tree, findings } = await zonesOf({
      ...main([zone('cluster', { contains: ['sub'] }), { id: 'sub', ref: 'sub.yaml' }]),
      'sub.yaml': { nodes: [zone('ns', { trust: 'tenant', contains: ['w'] }), svc('w')] },
    });
    expect(findings.filter((f) => f.ruleId === 'trust-level-undeclared')).toHaveLength(1);
    expect(tree.byId.get('ns')).toMatchObject({ path: 'cluster/ns', canvas: 'sub', address: 'sub:ns', holdsNodes: true });
    // The ref node is a non-zone node sitting directly in the cluster.
    expect(tree.byId.get('cluster')!.holdsNodes).toBe(true);
  });

  it('walks up past a subsystem whose ref node is in no zone', async () => {
    const { tree } = await zonesOf({
      ...main([zone('cluster', { contains: ['a'] }), { id: 'a', ref: 'a.yaml' }]),
      'a.yaml': { nodes: [{ id: 'b', ref: 'b.yaml' }] },
      'b.yaml': { nodes: [zone('deep', { contains: ['x'] }), svc('x')] },
    });
    expect(tree.byId.get('deep')!.path).toBe('cluster/deep');
  });

  it('a ref node with trust holds its subsystem\'s zones', async () => {
    const { tree } = await zonesOf({
      ...main([zone('cluster', { contains: ['sub'] }), { id: 'sub', ref: 'sub.yaml', trust: 'tenant' }], {
        trustLevels: ['tenant'],
      }),
      'sub.yaml': { nodes: [zone('ns', { contains: ['w'] }), svc('w')] },
    });
    expect(tree.byId.get('sub')).toMatchObject({ path: 'cluster/sub', address: 'main:sub' });
    expect(tree.byId.get('ns')).toMatchObject({ path: 'cluster/sub/ns', parentPath: 'cluster/sub' });
    expect(tree.trustZoneOf('cluster/sub/ns')!.id).toBe('sub');
  });

  it('a ref node with trust gives its subsystem\'s uncontained nodes its trust', async () => {
    const { tree } = await zonesOf({
      ...main([{ id: 'sub', ref: 'sub.yaml', trust: 'tenant' }], { trustLevels: ['tenant'] }),
      'sub.yaml': { nodes: [svc('loose')] },
    });
    // The ref zone holds the subsystem's loose node directly.
    expect(tree.byId.get('sub')!.holdsNodes).toBe(true);
    expect(tree.trustZoneOf('sub')!.id).toBe('sub');
  });

  it('a zone ref listed in another zone\'s contains nests under that zone, with the subsystem zones below it', async () => {
    const { tree } = await zonesOf({
      ...main([zone('outer', { contains: ['sub'] }), { id: 'sub', ref: 'sub.yaml', contains: ['m'] }, svc('m')]),
      'sub.yaml': { nodes: [zone('ns', { contains: ['w'] }), svc('w')] },
    });
    expect(tree.byId.get('sub')!.path).toBe('outer/sub');
    expect(tree.byId.get('ns')!.path).toBe('outer/sub/ns');
  });

  it('placement-conflict when two parents disagree; the first in load order wins, reported once', async () => {
    const { tree, findings } = await zonesOf(
      main([zone('a', { contains: ['z'] }), zone('b', { contains: ['z'] }), zone('z', { contains: ['x'] }), svc('x')]),
    );
    const f = findings.filter((x) => x.ruleId === 'placement-conflict');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'error', address: 'main:z', canvasId: 'main' });
    expect(tree.byId.get('z')!.path).toBe('a/z');
  });

  it('a containment cycle is reported and does not hang', async () => {
    const { tree, findings } = await zonesOf(main([zone('a', { contains: ['b'] }), zone('b', { contains: ['a'] })]));
    expect(findings.map((f) => f.ruleId)).toEqual(['placement-conflict']);
    expect(tree.byPath.size).toBe(2);
  });

  it('a trustless top-level zone nests under default; a trust zone is never defaulted', async () => {
    const { tree, findings } = await zonesOf(
      main(
        [
          zone('host', { trust: 'local', contains: ['app'] }),
          zone('rack', { contains: ['db'] }),
          zone('dmz', { trust: 'edge' }),
          svc('app'),
          svc('db'),
        ],
        { trustLevels: ['edge', 'local'], default: 'host' },
      ),
    );
    expect(findings).toEqual([]);
    expect(tree.byId.get('rack')).toMatchObject({ path: 'host/rack', parentPath: 'host', depth: 1 });
    expect(tree.byId.get('dmz')!.path).toBe('dmz');
    expect(tree.byId.get('host')!.path).toBe('host');
    expect(tree.defaultPath).toBe('host');
    expect(tree.trustZoneOf('host/rack')!.id).toBe('host');
  });

  it('default holds nodes when a non-zone node sits outside every trust zone', async () => {
    const withLoose = await zonesOf(
      main([zone('host', { trust: 'local' }), svc('loose')], { trustLevels: ['local'], default: 'host' }),
    );
    expect(withLoose.tree.byId.get('host')!.holdsNodes).toBe(true);
    const allPlaced = await zonesOf(
      main([zone('host', { trust: 'local' }), zone('t', { trust: 'local', contains: ['n'] }), svc('n')], {
        trustLevels: ['local'],
        default: 'host',
      }),
    );
    expect(allPlaced.tree.byId.get('host')!.holdsNodes).toBe(false);
  });

  it('zone-duplicate across canvases: the first wins', async () => {
    const { tree, findings } = await zonesOf({
      ...main([zone('a', { trust: 't' }), { id: 'sub', ref: 'sub.yaml' }], { trustLevels: ['t'] }),
      'sub.yaml': { nodes: [zone('a', { contains: ['x'] }), svc('x')] },
    });
    const f = findings.filter((x) => x.ruleId === 'zone-duplicate');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      severity: 'error',
      source: 'integrity',
      file: '.archcanvas/sub.yaml',
      canvasId: 'sub',
      address: 'sub:a',
    });
    expect(f[0]).not.toHaveProperty('deployment');
    expect(tree.byId.get('a')!.address).toBe('main:a');
    expect(tree.byPath.size).toBe(1);
  });

  it('zone-member-unknown for a contains entry that is not a node on that canvas', async () => {
    const { findings } = await zonesOf(main([zone('a', { contains: ['ghost'] })]));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      ruleId: 'zone-member-unknown',
      severity: 'error',
      file: '.archcanvas/main.yaml',
      address: 'main:a',
    });
  });

  it('zone-unknown for a bad default and for an unknown acceptsFrom', async () => {
    const { findings } = await zonesOf(
      main([zone('a', { trust: 'l', acceptsFrom: ['ghost'] })], { trustLevels: ['l'], default: 'nowhere' }),
    );
    expect(findings.map((f) => f.ruleId)).toEqual(['zone-unknown', 'zone-unknown']);
    const dflt = findings.find((f) => f.message.includes('Default'))!;
    expect(dflt.file).toBe('.archcanvas/main.yaml');
    expect(dflt.canvasId).toBe('__root__');
    expect(findings.find((f) => f.address === 'main:a')).toBeDefined();
  });

  it('trust-level-undeclared', async () => {
    const { findings } = await zonesOf(main([zone('a', { trust: 'high' })], { trustLevels: ['low'] }));
    expect(findings.map((f) => f.ruleId)).toEqual(['trust-level-undeclared']);
    expect(findings[0]).toMatchObject({ severity: 'error', address: 'main:a' });
  });

  it('carries decision and acceptsFrom on entries', async () => {
    const { tree } = await zonesOf(main([zone('a', { trust: 'l', decision: 'docs/x.md', acceptsFrom: ['a'] })], { trustLevels: ['l'] }));
    expect(tree.byId.get('a')).toMatchObject({ decision: 'docs/x.md', acceptsFrom: ['a'] });
  });

  it('ancestorsOrSelf, trustZoneOf and levelOf', async () => {
    const tree = await specTree(['tenant', 'platform'], [
      { id: 'cluster', zones: [{ id: 'platform', trust: 'platform', zones: [{ id: 'batch' }] }] },
    ]);
    expect(tree.ancestorsOrSelf('cluster/platform/batch').map((z) => z.id)).toEqual(['batch', 'platform', 'cluster']);
    expect(tree.ancestorsOrSelf('nope')).toEqual([]);
    expect(tree.trustZoneOf('cluster/platform/batch')!.id).toBe('platform');
    expect(tree.trustZoneOf('cluster')).toBeUndefined();
    expect(tree.levelOf('platform')).toBe(1);
    expect(tree.levelOf('x')).toBe(-1);
  });
});

describe('buildZoneTree: admits (cases copied from the deployment builder)', () => {
  const tree = (extra: Record<string, unknown> = {}) =>
    specTree(['tenant', 'platform'], [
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
    ]);

  it('no rule → true', async () => {
    expect((await tree()).admits('cluster/platform', 'cluster/tenant')).toBe(true);
  });

  it('same trust domain → true, including a non-trust sub-zone source', async () => {
    const t = await tree({ acceptsFrom: ['other'] });
    expect(t.admits('cluster/platform', 'cluster/platform/sub')).toBe(true);
    expect(t.admits('cluster/platform/sub', 'cluster/platform')).toBe(true);
  });

  it('a listed ancestor admits its sub-zones', async () => {
    const t = await tree({ acceptsFrom: ['tenant'] });
    expect(t.admits('cluster/platform', 'cluster/tenant/pod')).toBe(true);
    expect(t.admits('cluster/platform', 'cluster/tenant')).toBe(true);
  });

  it('a denied zone → false', async () => {
    const t = await tree({ acceptsFrom: ['platform'] });
    expect(t.admits('cluster/platform', 'cluster/tenant')).toBe(false);
    expect(t.admits('cluster/platform', 'cluster/tenant/pod')).toBe(false);
  });

  it('a nested lower-trust zone not listed → false', async () => {
    const t = await tree({ acceptsFrom: ['other'] });
    expect(t.admits('cluster/platform', 'cluster/platform/inner-tenant')).toBe(false);
  });

  it('unknown paths: unknown target has no rule → true; unknown source is denied when a rule exists', async () => {
    const t = await tree({ acceptsFrom: ['platform'] });
    expect(t.admits('nope', 'cluster/tenant')).toBe(true);
    expect(t.admits('cluster/platform', 'nope')).toBe(false);
  });

  describe('trust boundaries between a listed zone and the source', () => {
    const build = (acceptsFrom: string[]) =>
      specTree(['tenant', 'operator', 'platform'], [
        {
          id: 'operator',
          trust: 'operator',
          acceptsFrom,
          zones: [{ id: 'svc' }, { id: 'agent-pods', trust: 'tenant' }],
        },
      ]);

    it('same trust domain, non-trust sub-zone source → true', async () => {
      expect((await build(['operator'])).admits('operator', 'operator/svc')).toBe(true);
    });

    it('a zone that lists itself does not admit a lower-trust zone nested inside it', async () => {
      expect((await build(['operator'])).admits('operator', 'operator/agent-pods')).toBe(false);
    });

    it('listing the nested trust zone too admits it', async () => {
      expect((await build(['operator', 'agent-pods'])).admits('operator', 'operator/agent-pods')).toBe(true);
    });

    it('listing a trust-less parent does not admit a trust zone below it; listing the trust zone does', async () => {
      const mk = async (acceptsFrom: string[]) =>
        specTree(['tenant', 'platform'], [
          { id: 'platform', trust: 'platform', acceptsFrom },
          { id: 'cluster', zones: [{ id: 'tenant', trust: 'tenant' }] },
        ]);
      expect((await mk(['cluster'])).admits('platform', 'cluster/tenant')).toBe(false);
      expect((await mk(['tenant'])).admits('platform', 'cluster/tenant')).toBe(true);
    });
  });

  describe('everything not listed is denied', () => {
    const t = () =>
      specTree(['platform'], [
        {
          id: 'platform',
          trust: 'platform',
          zones: [{ id: 'web' }, { id: 'worker' }, { id: 'db', acceptsFrom: ['web'], zones: [{ id: 'replica' }] }],
        },
      ]);

    it('a sibling in the same trust domain is denied unless listed', async () => {
      const x = await t();
      expect(x.admits('platform/db', 'platform/web')).toBe(true);
      expect(x.admits('platform/db', 'platform/worker')).toBe(false);
    });

    it('the parent zone is denied unless listed', async () => {
      expect((await t()).admits('platform/db', 'platform')).toBe(false);
    });

    it('the zone admits itself and its own sub-zones', async () => {
      const x = await t();
      expect(x.admits('platform/db', 'platform/db')).toBe(true);
      expect(x.admits('platform/db', 'platform/db/replica')).toBe(true);
    });
  });
});
