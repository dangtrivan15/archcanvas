import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { loadProject } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildDeploymentZoneTree, buildZoneTree } from '@/core/overlay/zones';
import { resolveDeploymentPlacements, resolvePlacements } from '@/core/overlay/placement';
import { checkAccessRules, checkAccessRulesResolved } from '@/core/overlay/accessRules';
import { loadDeployments } from '@/storage/deploymentLoader';
import { deriveCrossings } from '@/core/overlay/crossings';
import { trustCrossingFindings } from '@/core/validation/trustCrossingRule';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';
import type { ValidationFinding } from '@/core/validation/types';
import { loadResolvedProject } from '@/storage/extendsResolver';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);
const { registry } = createRegistry(loadBuiltins(), new Map());

function dep(raw: Record<string, unknown>): LoadedDeployment {
  return {
    name: 'prod',
    filePath: '.archcanvas/deployments/prod.yaml',
    data: Deployment.parse({ kind: 'Deployment', apiVersion: 'v1', ...raw }),
  };
}

const node = (id: string) => ({ id, type: 'compute/service' });
const edge = (from: string, to: string, fp?: string, tp?: string) => ({
  from: { node: from, ...(fp ? { port: fp } : {}) },
  to: { node: to, ...(tp ? { port: tp } : {}) },
});

/** Runs the rule on a deployment over main.yaml with `nodes` and `edges`. */
async function run(raw: Record<string, unknown>, nodes: string[] = [], edges: unknown[] = []) {
  const fs = new InMemoryFileSystem();
  fs.seed({ '.archcanvas/main.yaml': y({ project: { name: 'T' }, nodes: nodes.map(node), edges }) });
  const index = buildProjectIndex(await loadProject(fs));
  const d = dep(raw);
  const { tree } = buildDeploymentZoneTree(d);
  const { placements } = resolveDeploymentPlacements(index, tree, d);
  return checkAccessRules(index, tree, placements, d);
}

const LEVELS = ['tenant', 'platform', 'control'];
const ENF = [{ kind: 'network-policy' }];

describe('access-rule-unenforced', () => {
  it('reports nothing without acceptsFrom', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform' },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f).toEqual([]);
  });

  it('reports nothing when the allow-list is enforced', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'], enforcedBy: ENF },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f).toEqual([]);
  });

  it('a lower-trust denied zone is "up": critical', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      ruleId: 'access-rule-unenforced',
      severity: 'critical',
      source: 'builtin-rule',
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
    });
    expect(f[0].message).toContain('b (tenant, up)');
  });

  it('a higher-trust denied zone is "down": info', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'tenant', acceptsFrom: ['a'] },
        { id: 'b', trust: 'platform' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['info']);
    expect(f[0].message).toContain('b (platform, down)');
  });

  it('same level, different zone is "lateral": warning', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
        { id: 'b', trust: 'platform' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['warning']);
    expect(f[0].message).toContain('b (platform, lateral)');
  });

  it('an undeclared trust level gives "unknown": warning', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
        { id: 'b', trust: 'mystery' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['warning']);
    expect(f[0].message).toContain('b (mystery, unknown)');
  });

  it('the worst direction wins and denied zones are listed in sorted order', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
        { id: 'z', trust: 'control' },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('critical');
    const m = f[0].message;
    expect(m.indexOf('b (tenant, up)')).toBeGreaterThan(-1);
    expect(m.indexOf('z (control, down)')).toBeGreaterThan(m.indexOf('b (tenant, up)'));
  });

  it('a zone without a trust zone gets "unknown": warning', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', acceptsFrom: ['a'] },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['warning']);
    expect(f[0].message).toContain('b (tenant, unknown)');
  });

  it('listing the parent trust zone admits its whole domain', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        {
          id: 'p',
          trust: 'platform',
          zones: [{ id: 'inner', acceptsFrom: ['p'] }, { id: 'sib' }],
        },
      ],
    });
    expect(f).toEqual([]);
  });

  it('a sibling in the same trust domain is denied unless listed', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        {
          id: 'p',
          trust: 'platform',
          zones: [{ id: 'inner', acceptsFrom: [] }, { id: 'sib', zones: [{ id: 'deeper' }] }],
        },
      ],
    });
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('warning');
    // The maximal denied zone only; its sub-zone and the enclosing 'p' are not listed.
    expect(f[0].message).toBe(
      "Zone 'p/inner' accepts only its own trust domain, but nothing enforces it; p/sib (platform, lateral) could reach it",
    );
  });

  it('a listed zone admits its own sub-zones but not a nested trust zone', async () => {
    const base = (accepts: string[]) =>
      run({
        trustLevels: LEVELS,
        zones: [
          {
            id: 'cluster',
            zones: [
              { id: 'p', trust: 'platform', acceptsFrom: accepts },
              { id: 'other', trust: 'platform', zones: [{ id: 'sub' }] },
            ],
          },
        ],
      });
    // 'other' is a lateral trust zone; listing it admits its own domain.
    expect(await base(['other'])).toEqual([]);
    expect(await base(['p'])).toHaveLength(1);
    // the listed ancestor 'cluster' has no trust: it admits nothing across a trust boundary
    expect(await base(['cluster'])).toHaveLength(1);
  });

  it('a nested lower-trust zone inside the listed zone counts as denied unless listed', async () => {
    const mk = async (accepts: string[]) =>
      (
        await run({
          trustLevels: LEVELS,
          zones: [
            {
              id: 'p',
              trust: 'platform',
              acceptsFrom: accepts,
              zones: [{ id: 't', trust: 'tenant' }],
            },
          ],
        })
      ).filter((x) => x.ruleId === 'access-rule-unenforced');
    const denied = await mk(['p']);
    expect(denied).toHaveLength(1);
    expect(denied[0].message).toContain('p/t (tenant, up)');
    expect(await mk(['p', 't'])).toEqual([]);
    // The zone lists itself implicitly, so an empty list denies the nested zone too.
    expect((await mk([]))[0].message).toContain('p/t (tenant, up)');
  });

  it('zones without trust levels are denied with direction unknown: warning', async () => {
    const f = await run({
      zones: [{ id: 'web' }, { id: 'worker' }, { id: 'db', acceptsFrom: ['web'] }],
    });
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('warning');
    expect(f[0].message).toBe("Zone 'db' accepts only from web, but nothing enforces it; worker could reach it");
  });

  describe('ancestor zones that hold nodes', () => {
    const NODES = ['web', 'db', 'ops'];
    const carve = (opts: { placeInCluster: boolean; accepts?: string[]; trust?: boolean }) =>
      run(
        {
          ...(opts.trust ? { trustLevels: ['low', 'high'] } : {}),
          zones: [
            {
              id: 'cluster',
              ...(opts.trust ? { trust: 'low' } : {}),
              ...(opts.placeInCluster ? { place: ['main:ops'] } : {}),
              zones: [
                { id: 'web-zone', place: ['main:web'] },
                {
                  id: 'db-zone',
                  ...(opts.trust ? { trust: 'high' } : {}),
                  acceptsFrom: opts.accepts ?? ['web-zone'],
                  place: ['main:db'],
                },
              ],
            },
          ],
        },
        NODES,
      ).then((f) => f.filter((x) => x.ruleId === 'access-rule-unenforced'));

    it('lists an ancestor with directly placed nodes (carve-out)', async () => {
      const f = await carve({ placeInCluster: true });
      expect(f).toHaveLength(1);
      expect(f[0].severity).toBe('warning');
      expect(f[0].message).toBe(
        "Zone 'cluster/db-zone' accepts only from web-zone, but nothing enforces it; cluster could reach it",
      );
    });

    it('a low-trust ancestor holding nodes is "up": critical', async () => {
      const f = await carve({ placeInCluster: true, trust: true });
      expect(f).toHaveLength(1);
      expect(f[0].severity).toBe('critical');
      expect(f[0].message).toContain('cluster (low, up)');
    });

    it('a grouping-only ancestor is not listed', async () => {
      expect(await carve({ placeInCluster: false })).toEqual([]);
    });

    it('a listed ancestor is admitted and not listed', async () => {
      expect(await carve({ placeInCluster: true, accepts: ['web-zone', 'cluster'] })).toEqual([]);
    });
  });

  it('emits one finding per zone, sorted by zone path', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        { id: 'z', trust: 'platform', acceptsFrom: ['z'] },
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
      ],
    });
    expect(f.map((x) => /^Zone '([^']+)'/.exec(x.message)?.[1])).toEqual(['a', 'z']);
  });
});

describe('access-rule-violated', () => {
  const RAW = {
    trustLevels: LEVELS,
    zones: [
      { id: 'p', trust: 'platform', acceptsFrom: ['p'], enforcedBy: ENF, place: ['main:db', 'main:b', 'main:x', 'main:y'] },
      { id: 't', trust: 'tenant', place: ['main:web', 'main:a', 'main:z'] },
    ],
  };
  const violated = (f: Awaited<ReturnType<typeof run>>) => f.filter((x) => x.ruleId === 'access-rule-violated');

  it('reports an edge from a denied zone, naming the zone', async () => {
    const f = await run(RAW, ['web', 'db'], [edge('web', 'db')]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      ruleId: 'access-rule-violated',
      severity: 'error',
      source: 'integrity',
      address: 'main:web',
      edgeKey: 'main:web→main:db',
      canvasId: 'main',
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
    });
    expect(f[0].message).toBe(
      "main:web → main:db enters zone 'p', which accepts only from p, from zone 't'",
    );
  });

  it('admits an edge inside the zone', async () => {
    expect(await run(RAW, ['db', 'b'], [edge('db', 'b')])).toEqual([]);
  });

  it('flags an unplaced source into a zone with an allow-list', async () => {
    const f = await run(RAW, ['free', 'db'], [edge('free', 'db')]);
    expect(f.map((x) => [x.ruleId, x.address])).toEqual([['access-rule-violated', 'main:free']]);
    expect(f[0].message).toContain('from an unplaced node');
  });

  it('checks edges that cross no trust boundary', async () => {
    const f = await run(
      {
        trustLevels: LEVELS,
        zones: [
          {
            id: 'p',
            trust: 'platform',
            zones: [
              { id: 'web', place: ['main:web'] },
              { id: 'worker', place: ['main:worker'] },
              { id: 'db', acceptsFrom: ['web'], enforcedBy: ENF, place: ['main:db'] },
            ],
          },
        ],
      },
      ['web', 'worker', 'db'],
      [edge('web', 'db'), edge('worker', 'db')],
    );
    expect(f.map((x) => [x.ruleId, x.address])).toEqual([['access-rule-violated', 'main:worker']]);
  });

  it('an empty acceptsFrom names the own trust domain in the message', async () => {
    const f = await run(
      { zones: [{ id: 'z', acceptsFrom: [], enforcedBy: ENF, place: ['main:db'] }, { id: 's', place: ['main:web'] }] },
      ['web', 'db'],
      [edge('web', 'db')],
    );
    expect(f.map((x) => x.message)).toEqual([
      "main:web → main:db enters zone 'z', which accepts only its own trust domain, from zone 's'",
    ]);
  });

  it('a nested lower-trust zone may not reach its parent unless listed', async () => {
    const mk = (acceptsFrom: string[]) =>
      run(
        {
          trustLevels: ['tenant', 'operator'],
          zones: [
            {
              id: 'operator',
              trust: 'operator',
              acceptsFrom,
              enforcedBy: ENF,
              place: ['main:op'],
              zones: [
                { id: 'svc', place: ['main:helper'] },
                { id: 'agent-pods', trust: 'tenant', place: ['main:agent'] },
              ],
            },
          ],
        },
        ['op', 'helper', 'agent'],
        [edge('helper', 'op'), edge('agent', 'op')],
      );
    expect(violated(await mk([])).map((x) => x.address)).toEqual(['main:agent']);
    expect(violated(await mk(['agent-pods']))).toEqual([]);
  });

  it('a rule on an ancestor applies to nested targets; reports once at the nearest', async () => {
    const f = violated(
      await run(
        {
          trustLevels: LEVELS,
          zones: [
            {
              id: 'p',
              trust: 'platform',
              acceptsFrom: ['p'],
              enforcedBy: ENF,
              zones: [{ id: 'inner', acceptsFrom: ['p/none-such'], enforcedBy: ENF, place: ['main:b'] }],
            },
            { id: 't', trust: 'tenant', place: ['main:a'] },
          ],
        },
        ['a', 'b'],
        [edge('a', 'b')],
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain("'p/inner'");
  });

  it('skips a target with no placement and an endpoint in conflict', async () => {
    const f = await run(
      {
        zones: [
          { id: 'p', acceptsFrom: [], enforcedBy: ENF, place: ['main:db', 'main:x'] },
          { id: 'q', place: ['main:x'] },
        ],
      },
      ['a', 'db', 'x', 'free'],
      [edge('a', 'free'), edge('x', 'db')],
    );
    expect(violated(f)).toEqual([]);
  });

  it('sorts by from then to', async () => {
    const f = await run(RAW, ['a', 'b', 'x', 'y', 'z'], [edge('z', 'x'), edge('a', 'y'), edge('a', 'b')]);
    expect(f.map((x) => x.edgeKey)).toEqual(['main:a→main:b', 'main:a→main:y', 'main:z→main:x']);
  });

  it('includes ports in the edge key and the message', async () => {
    const f = await run(RAW, ['web', 'db'], [edge('web', 'db', 'out', 'in')]);
    expect(f[0].edgeKey).toBe('main:web#out→main:db#in');
    expect(f[0].message).toContain("main:web (port 'out') → main:db (port 'in')");
  });
});

describe('trust-zone-nested', () => {
  it('warns on a trust zone nested in a different trust level', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [{ id: 'p', trust: 'platform', zones: [{ id: 't', trust: 'tenant' }] }],
    });
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      ruleId: 'trust-zone-nested',
      severity: 'warning',
      source: 'integrity',
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
    });
    expect(f[0].message).toContain("'p/t'");
    expect(f[0].message).toContain("'p'");
    expect(f[0].suggestion).toMatch(/siblings/);
    expect(f[0].suggestion).toMatch(/acceptsFrom/);
  });

  it('is silent when the outer zone has acceptsFrom', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        {
          id: 'p',
          trust: 'platform',
          acceptsFrom: ['p'],
          enforcedBy: ENF,
          zones: [{ id: 't', trust: 'tenant' }],
        },
      ],
    });
    expect(f.filter((x) => x.ruleId === 'trust-zone-nested')).toEqual([]);
  });

  it('is silent when an intermediate zone has acceptsFrom', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        {
          id: 'p',
          trust: 'platform',
          zones: [{ id: 'mid', acceptsFrom: ['p'], enforcedBy: ENF, zones: [{ id: 't', trust: 'tenant' }] }],
        },
      ],
    });
    expect(f.filter((x) => x.ruleId === 'trust-zone-nested')).toEqual([]);
  });

  it('is silent for the same trust level and for siblings under a trustless parent', async () => {
    expect(
      await run({
        trustLevels: LEVELS,
        zones: [{ id: 'p', trust: 'platform', zones: [{ id: 'q', trust: 'platform' }] }],
      }),
    ).toEqual([]);
    expect(
      await run({
        trustLevels: LEVELS,
        zones: [
          {
            id: 'c',
            zones: [
              { id: 'p', trust: 'platform' },
              { id: 't', trust: 'tenant' },
            ],
          },
        ],
      }),
    ).toEqual([]);
  });

  it('skips over a same-level ancestor to the nearest differing one', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [
        {
          id: 'p',
          trust: 'platform',
          zones: [{ id: 't', trust: 'tenant', zones: [{ id: 't2', trust: 'tenant' }] }],
        },
      ],
    });
    const nested = f.filter((x) => x.ruleId === 'trust-zone-nested');
    expect(nested.map((x) => x.message)).toHaveLength(2);
    expect(nested[1].message).toContain("'p/t/t2'");
    expect(nested[1].message).toContain("'p'");
  });
});

describe('unknown references', () => {
  it('an acceptsFrom id that does not exist is not reported here', async () => {
    const f = await run({
      trustLevels: LEVELS,
      zones: [{ id: 'a', trust: 'platform', acceptsFrom: ['ghost'], enforcedBy: ENF }],
    });
    expect(f).toEqual([]);
  });
});

describe('end to end on a loaded project', () => {
  const MAIN = y({
    project: { name: 'P8' },
    nodes: [
      { id: 'web', type: 'compute/service', args: { language: 'Go' } },
      { id: 'worker', type: 'compute/worker' },
      { id: 'db', type: 'data/database', args: { engine: 'PostgreSQL' } },
    ],
    edges: [edge('web', 'db'), edge('worker', 'db')],
  });

  async function model(deployment: string, main = MAIN) {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/main.yaml': main, '.archcanvas/deployments/d.yaml': deployment });
    const index = buildProjectIndex(await loadProject(fs as FileSystem));
    const { deployments } = await loadDeployments(fs as FileSystem);
    expect(deployments).toHaveLength(1);
    const loaded = deployments[0];
    const { tree, findings: zoneFindings } = buildDeploymentZoneTree(loaded);
    const { placements, findings: placementFindings } = resolveDeploymentPlacements(index, tree, loaded);
    const { crossings, findings: crossingFindings } = deriveCrossings(index, tree, placements, loaded, registry);
    const findings = [
      ...zoneFindings,
      ...placementFindings,
      ...crossingFindings,
      ...trustCrossingFindings(loaded, crossings),
      ...checkAccessRules(index, tree, placements, loaded),
    ];
    return { findings, crossings };
  }
  const rules = (fs: ValidationFinding[]) => fs.filter((f) => f.ruleId.startsWith('access-rule-'));

  it('a deployment without trust levels: worker -> db is denied and the rule is unenforced', async () => {
    const d = await model(
      [
        'kind: Deployment',
        'apiVersion: v1',
        'zones:',
        '  - { id: web-zone, place: [main:web] }',
        '  - { id: worker-zone, place: [main:worker] }',
        '  - { id: db-zone, acceptsFrom: [web-zone], place: [main:db] }',
      ].join('\n'),
    );
    expect(rules(d.findings).map((f) => [f.ruleId, f.severity, f.address])).toEqual([
      ['access-rule-unenforced', 'warning', undefined],
      ['access-rule-violated', 'error', 'main:worker'],
    ]);
    expect(d.findings[0].message).toBe(
      "Zone 'db-zone' accepts only from web-zone, but nothing enforces it; worker-zone could reach it",
    );
  });

  it('a single trust zone: same findings, the denied sibling is lateral', async () => {
    const d = await model(
      [
        'kind: Deployment',
        'apiVersion: v1',
        'trustLevels: [platform]',
        'zones:',
        '  - id: platform',
        '    trust: platform',
        '    zones:',
        '      - { id: web-zone, place: [main:web] }',
        '      - { id: worker-zone, place: [main:worker] }',
        '      - { id: db-zone, acceptsFrom: [web-zone], place: [main:db] }',
      ].join('\n'),
    );
    expect(d.crossings).toEqual([]);
    expect(rules(d.findings).map((f) => [f.ruleId, f.severity, f.address])).toEqual([
      ['access-rule-unenforced', 'warning', undefined],
      ['access-rule-violated', 'error', 'main:worker'],
    ]);
    expect(rules(d.findings)[0].message).toContain('platform/worker-zone (platform, lateral) could reach it');
  });

  it('crossings and access rules agree on a nested lower-trust source', async () => {
    const d = await model(
      [
        'kind: Deployment',
        'apiVersion: v1',
        'trustLevels: [low, high]',
        'zones:',
        '  - id: core',
        '    trust: high',
        '    acceptsFrom: []',
        '    enforcedBy: [{ kind: network-policy }]',
        '    place: [main:db, main:web]',
        '    zones:',
        '      - { id: sandbox, trust: low, place: [main:worker] }',
      ].join('\n'),
    );
    // worker sits inside 'core', so 'core' is not entered; its allow-list still governs the edge.
    const c = d.crossings.find((x) => x.from === 'main:worker');
    expect(c).toMatchObject({ direction: 'up', enforced: true });
    expect(c?.enforcedBy).toEqual([{ source: 'zone', zone: 'core', kind: 'network-policy' }]);
    expect(rules(d.findings).map((f) => [f.ruleId, f.address])).toEqual([['access-rule-violated', 'main:worker']]);
    expect(d.findings.some((f) => f.ruleId === 'trust-crossing-unenforced')).toBe(false);
  });

  it('an unplaced source into an allow-list zone is a violation and an enforced crossing', async () => {
    const d = await model(
      [
        'kind: Deployment',
        'apiVersion: v1',
        'trustLevels: [low, high]',
        'zones:',
        '  - { id: high, trust: high, acceptsFrom: [high], enforcedBy: [{ kind: netpol }], place: [main:db] }',
        '  - { id: low, trust: low, place: [main:web] }',
      ].join('\n'),
    );
    const c = d.crossings.find((x) => x.from === 'main:worker');
    expect(c).toMatchObject({ direction: 'unknown', enforced: true });
    expect(c?.fromZone).toBeUndefined();
    expect(rules(d.findings).map((f) => [f.ruleId, f.address])).toEqual([
      ['access-rule-violated', 'main:web'],
      ['access-rule-violated', 'main:worker'],
    ]);
    expect(d.findings.find((f) => f.address === 'main:worker' && f.ruleId === 'access-rule-violated')?.message).toContain(
      'from an unplaced node',
    );
  });
});

// ---------------------------------------------------------------------------
// checkAccessRulesResolved: the same rules over containment.
// ---------------------------------------------------------------------------


const zn = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'zone/namespace', ...extra });
const sv = (id: string) => ({ id, type: 'compute/service' });

async function runR(nodes: unknown[], edges: unknown[] = [], extra: Record<string, unknown> = {}) {
  const fs = new InMemoryFileSystem();
  fs.seed({ '.archcanvas/main.yaml': y({ project: { name: 'T' }, nodes, edges, ...extra }) });
  const view = await loadResolvedProject(fs, null, new Map());
  const idx = buildProjectIndex(view.project);
  const file = view.project.root.filePath;
  const { tree } = buildZoneTree(idx, view.project.root.data, file);
  const { placements } = resolvePlacements(idx, tree);
  return checkAccessRulesResolved(idx, tree, placements, file);
}
const lv = { trustLevels: LEVELS };

describe('checkAccessRulesResolved: access-rule-unenforced', () => {
  it('reports nothing without acceptsFrom', async () => {
    expect(await runR([zn('a', { trust: 'platform', contains: [] }), zn('b', { trust: 'tenant', contains: [] })], [], lv)).toEqual([]);
  });

  it('reports nothing when the allow-list is enforced', async () => {
    expect(
      await runR([zn('a', { trust: 'platform', acceptsFrom: ['a'], enforcedBy: ENF, contains: [] }), zn('b', { trust: 'tenant', contains: [] })], [], lv),
    ).toEqual([]);
  });

  it.each([
    ['tenant', 'platform', 'platform', 'b (platform, down)', 'info'],
    ['platform', 'tenant', 'tenant', 'b (tenant, up)', 'critical'],
    ['platform', 'platform', 'platform', 'b (platform, lateral)', 'warning'],
    ['platform', 'mystery', 'mystery', 'b (mystery, unknown)', 'warning'],
  ])('a denied zone at %s -> %s is ranked', async (own, other, _o, text, severity) => {
    const f = await runR(
      [zn('a', { trust: own, acceptsFrom: ['a'], contains: [] }), zn('b', { trust: other, contains: [] })],
      [],
      lv,
    );
    expect(f.map((x) => x.severity)).toEqual([severity]);
    expect(f[0].message).toContain(text);
    expect(f[0]).toMatchObject({ ruleId: 'access-rule-unenforced', source: 'builtin-rule', file: '.archcanvas/main.yaml', address: 'main:a' });
    expect(f[0]).not.toHaveProperty('deployment');
  });

  it('emits one finding per zone, sorted by zone path', async () => {
    const f = await runR(
      [zn('z', { trust: 'platform', acceptsFrom: ['z'], contains: [] }), zn('a', { trust: 'platform', acceptsFrom: ['a'], contains: [] })],
      [],
      lv,
    );
    expect(f.map((x) => /^Zone '([^']+)'/.exec(x.message)?.[1])).toEqual(['a', 'z']);
  });

  describe('ancestor zones that hold nodes', () => {
    const carve = (opts: { holds: boolean; accepts?: string[]; trust?: boolean }) =>
      runR(
        [
          zn('cluster', {
            ...(opts.trust ? { trust: 'low' } : {}),
            contains: ['web-zone', 'db-zone', ...(opts.holds ? ['ops'] : [])],
          }),
          zn('web-zone', { contains: ['web'] }),
          zn('db-zone', { ...(opts.trust ? { trust: 'high' } : {}), acceptsFrom: opts.accepts ?? ['web-zone'], contains: ['db'] }),
          sv('web'),
          sv('db'),
          sv('ops'),
        ],
        [],
        opts.trust ? { trustLevels: ['low', 'high'] } : {},
      ).then((f) => f.filter((x) => x.ruleId === 'access-rule-unenforced'));

    it('lists an ancestor with directly held nodes (carve-out)', async () => {
      const f = await carve({ holds: true });
      expect(f).toHaveLength(1);
      expect(f[0].severity).toBe('warning');
      expect(f[0].message).toBe(
        "Zone 'cluster/db-zone' accepts only from web-zone, but nothing enforces it; cluster could reach it",
      );
    });

    it('a low-trust ancestor holding nodes is "up": critical', async () => {
      const f = await carve({ holds: true, trust: true });
      expect(f).toHaveLength(1);
      expect(f[0].severity).toBe('critical');
      expect(f[0].message).toContain('cluster (low, up)');
    });

    it('a grouping-only ancestor is not listed', async () => {
      expect(await carve({ holds: false })).toEqual([]);
    });

    it('a listed ancestor is admitted and not listed', async () => {
      expect(await carve({ holds: true, accepts: ['web-zone', 'cluster'] })).toEqual([]);
    });
  });
});

describe('checkAccessRulesResolved: access-rule-violated', () => {
  const nodes = [
    zn('web-zone', { contains: ['web'] }),
    zn('worker-zone', { contains: ['worker'] }),
    zn('db-zone', { acceptsFrom: ['web-zone'], contains: ['db'] }),
    sv('web'),
    sv('worker'),
    sv('db'),
  ];

  it('flags the edge from a denied zone, and the unenforced rule', async () => {
    const f = await runR(nodes, [edge('web', 'db'), edge('worker', 'db', 'p', 'q')]);
    expect(f.map((x) => [x.ruleId, x.severity, x.address])).toEqual([
      ['access-rule-unenforced', 'warning', 'main:db-zone'],
      ['access-rule-violated', 'error', 'main:worker'],
    ]);
    expect(f[0].message).toBe("Zone 'db-zone' accepts only from web-zone, but nothing enforces it; worker-zone could reach it");
    expect(f[1]).toMatchObject({ file: '.archcanvas/main.yaml', canvasId: 'main', edgeKey: 'main:worker#p→main:db#q' });
    expect(f[1]).not.toHaveProperty('deployment');
  });

  it('an unplaced source is rejected by every allow-list', async () => {
    const f = await runR([...nodes, sv('loose')], [edge('loose', 'db')]);
    expect(f.filter((x) => x.ruleId === 'access-rule-violated').map((x) => x.address)).toEqual(['main:loose']);
  });

  it('a single trust zone: the denied sibling is lateral', async () => {
    const f = await runR(
      [zn('platform', { trust: 'platform', contains: ['web-zone', 'worker-zone', 'db-zone'] }), ...nodes],
      [edge('worker', 'db')],
      { trustLevels: ['platform'] },
    );
    expect(f[0].message).toContain('platform/worker-zone (platform, lateral) could reach it');
  });

  it('a zone node as the source is its own zone', async () => {
    const f = await runR(
      [zn('db-zone', { acceptsFrom: ['web-zone'], enforcedBy: ENF, contains: ['db'] }), zn('web-zone', { contains: [] }), zn('other', { contains: [] }), sv('db')],
      [edge('other', 'db'), edge('web-zone', 'db')],
    );
    expect(f.map((x) => [x.ruleId, x.address])).toEqual([['access-rule-violated', 'main:other']]);
  });

  it('a zone node as the target enters its own allow-list', async () => {
    const f = await runR(
      [zn('db-zone', { acceptsFrom: ['web-zone'], enforcedBy: ENF, contains: [] }), zn('web-zone', { contains: ['web'] }), sv('web'), sv('x')],
      [edge('web', 'db-zone'), edge('x', 'db-zone')],
    );
    expect(f.map((x) => [x.ruleId, x.address])).toEqual([['access-rule-violated', 'main:x']]);
  });

  it('skips an edge whose endpoint conflicts', async () => {
    const f = await runR(
      [zn('z1', { contains: ['worker'] }), zn('z2', { contains: ['worker'] }), zn('db-zone', { acceptsFrom: ['web-zone'], enforcedBy: ENF, contains: ['db'] }), sv('worker'), sv('db')],
      [edge('worker', 'db')],
    );
    expect(f.filter((x) => x.ruleId === 'access-rule-violated')).toEqual([]);
  });
});

describe('checkAccessRulesResolved: trust-zone-nested', () => {
  it('warns on a trust zone nested in a different trust level, on the inner zone canvas file', async () => {
    const f = await runR(
      [zn('p', { trust: 'platform', contains: ['t'] }), zn('t', { trust: 'tenant', contains: [] })],
      [],
      lv,
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ ruleId: 'trust-zone-nested', severity: 'warning', source: 'integrity', file: '.archcanvas/main.yaml', address: 'main:t' });
    expect(f[0]).not.toHaveProperty('deployment');
    expect(f[0].message).toContain("'p/t'");
    expect(f[0].suggestion).toMatch(/siblings/);
  });

  it('is silent when a zone between them sets acceptsFrom', async () => {
    const f = await runR(
      [zn('p', { trust: 'platform', acceptsFrom: ['p'], enforcedBy: ENF, contains: ['t'] }), zn('t', { trust: 'tenant', contains: [] })],
      [],
      lv,
    );
    expect(f).toEqual([]);
  });

  it('is silent for the same trust level', async () => {
    const f = await runR([zn('p', { trust: 'platform', contains: ['t'] }), zn('t', { trust: 'platform', contains: [] })], [], lv);
    expect(f).toEqual([]);
  });
});
