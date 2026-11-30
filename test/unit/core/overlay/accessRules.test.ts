import { describe, it, expect } from 'vitest';
import { buildZoneTree } from '@/core/overlay/zones';
import { checkAccessRules } from '@/core/overlay/accessRules';
import type { Crossing } from '@/core/overlay/crossings';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';

function dep(raw: Record<string, unknown>): LoadedDeployment {
  return {
    name: 'prod',
    filePath: '.archcanvas/deployments/prod.yaml',
    data: Deployment.parse({ kind: 'Deployment', apiVersion: 'v1', ...raw }),
  };
}

function run(raw: Record<string, unknown>, crossings: Crossing[] = []) {
  const d = dep(raw);
  const { tree } = buildZoneTree(d);
  return checkAccessRules(tree, crossings, d);
}

function crossing(from: string, to: string, fromZone: string | undefined, toZone: string): Crossing {
  const c: Crossing = { canvas: '__root__', from, to, toZone, direction: 'unknown', enforcedBy: [], enforced: false };
  if (fromZone !== undefined) c.fromZone = fromZone;
  return c;
}

const LEVELS = ['tenant', 'platform', 'control'];
const ENF = [{ kind: 'network-policy' }];

describe('access-rule-unenforced', () => {
  it('reports nothing without acceptsFrom', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform' },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f).toEqual([]);
  });

  it('reports nothing when the allow-list is enforced', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'], enforcedBy: ENF },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f).toEqual([]);
  });

  it('a lower-trust denied zone is "up": critical', () => {
    const f = run({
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

  it('a higher-trust denied zone is "down": info', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'tenant', acceptsFrom: ['a'] },
        { id: 'b', trust: 'platform' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['info']);
    expect(f[0].message).toContain('b (platform, down)');
  });

  it('same level, different zone is "lateral": warning', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
        { id: 'b', trust: 'platform' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['warning']);
    expect(f[0].message).toContain('b (platform, lateral)');
  });

  it('an undeclared trust level gives "unknown": warning', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', trust: 'platform', acceptsFrom: ['a'] },
        { id: 'b', trust: 'mystery' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['warning']);
    expect(f[0].message).toContain('b (mystery, unknown)');
  });

  it('the worst direction wins and denied zones are listed in sorted order', () => {
    const f = run({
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

  it('a zone without a trust zone gets "unknown": warning', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        { id: 'a', acceptsFrom: ['a'] },
        { id: 'b', trust: 'tenant' },
      ],
    });
    expect(f.map((x) => x.severity)).toEqual(['warning']);
    expect(f[0].message).toContain('b (tenant, unknown)');
  });

  it('the same trust domain is implicitly admitted', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [
        {
          id: 'p',
          trust: 'platform',
          zones: [{ id: 'inner', acceptsFrom: ['p'] }],
        },
      ],
    });
    expect(f).toEqual([]);
  });

  it('a listed zone admits its own sub-zones but not a nested trust zone', () => {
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
    expect(base(['other'])).toEqual([]);
    expect(base(['p'])).toHaveLength(1);
    // the listed ancestor 'cluster' has no trust: it admits nothing across a trust boundary
    expect(base(['cluster'])).toHaveLength(1);
  });

  it('a nested lower-trust zone inside the listed zone counts as denied unless listed', () => {
    const mk = (accepts: string[]) =>
      run({
        trustLevels: LEVELS,
        zones: [
          {
            id: 'p',
            trust: 'platform',
            acceptsFrom: accepts,
            zones: [{ id: 't', trust: 'tenant' }],
          },
        ],
      }).filter((x) => x.ruleId === 'access-rule-unenforced');
    const denied = mk(['p']);
    expect(denied).toHaveLength(1);
    expect(denied[0].message).toContain('p/t (tenant, up)');
    expect(mk(['p', 't'])).toEqual([]);
  });

  it('emits one finding per zone, sorted by zone path', () => {
    const f = run({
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
      { id: 'p', trust: 'platform', acceptsFrom: ['p'], enforcedBy: ENF },
      { id: 't', trust: 'tenant' },
    ],
  };

  it('reports a crossing from a denied zone, naming the zone', () => {
    const f = run(RAW, [crossing('main:web', 'main:db', 't', 'p')]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      ruleId: 'access-rule-violated',
      severity: 'error',
      source: 'integrity',
      address: 'main:web',
      edgeKey: 'main:web→main:db',
      canvasId: '__root__',
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
    });
    expect(f[0].message).toContain("'p'");
  });

  it('admits a crossing from an allowed zone', () => {
    expect(run(RAW, [crossing('main:a', 'main:b', 'p', 'p')])).toEqual([]);
  });

  it('flags an unplaced source into a zone with an allow-list', () => {
    const f = run(RAW, [crossing('main:a', 'main:b', undefined, 'p')]);
    expect(f.map((x) => x.ruleId)).toEqual(['access-rule-violated']);
  });

  it('a rule on an ancestor applies to nested targets; reports once at the nearest', () => {
    const f = run(
      {
        trustLevels: LEVELS,
        zones: [
          {
            id: 'p',
            trust: 'platform',
            acceptsFrom: ['p'],
            zones: [{ id: 'inner', acceptsFrom: ['p/none-such'] }],
          },
          { id: 't', trust: 'tenant' },
        ],
      },
      [crossing('main:a', 'main:b', 't', 'p/inner')],
    ).filter((x) => x.ruleId === 'access-rule-violated');
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain("'p/inner'");
  });

  it('sorts by from then to', () => {
    const f = run(RAW, [
      crossing('main:z', 'main:x', 't', 'p'),
      crossing('main:a', 'main:y', 't', 'p'),
      crossing('main:a', 'main:b', 't', 'p'),
    ]);
    expect(f.map((x) => x.edgeKey)).toEqual(['main:a→main:b', 'main:a→main:y', 'main:z→main:x']);
  });

  it('includes ports in the edge key', () => {
    const c = crossing('main:web', 'main:db', 't', 'p');
    c.fromPort = 'out';
    c.toPort = 'in';
    expect(run(RAW, [c])[0].edgeKey).toBe('main:web#out→main:db#in');
  });
});

describe('trust-zone-nested', () => {
  it('warns on a trust zone nested in a different trust level', () => {
    const f = run({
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

  it('is silent when the outer zone has acceptsFrom', () => {
    const f = run({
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

  it('is silent when an intermediate zone has acceptsFrom', () => {
    const f = run({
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

  it('is silent for the same trust level and for siblings under a trustless parent', () => {
    expect(
      run({
        trustLevels: LEVELS,
        zones: [{ id: 'p', trust: 'platform', zones: [{ id: 'q', trust: 'platform' }] }],
      }),
    ).toEqual([]);
    expect(
      run({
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

  it('skips over a same-level ancestor to the nearest differing one', () => {
    const f = run({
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
  it('an acceptsFrom id that does not exist is not reported here', () => {
    const f = run({
      trustLevels: LEVELS,
      zones: [{ id: 'a', trust: 'platform', acceptsFrom: ['ghost'], enforcedBy: ENF }],
    });
    expect(f).toEqual([]);
  });
});
