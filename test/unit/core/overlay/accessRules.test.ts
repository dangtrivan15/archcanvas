import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildZoneTree } from '@/core/overlay/zones';
import { resolvePlacements } from '@/core/overlay/placement';
import { checkAccessRules } from '@/core/overlay/accessRules';
import { loadResolvedProject } from '@/storage/extendsResolver';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

const edge = (from: string, to: string, fp?: string, tp?: string) => ({
  from: { node: from, ...(fp ? { port: fp } : {}) },
  to: { node: to, ...(tp ? { port: tp } : {}) },
});

const LEVELS = ['tenant', 'platform', 'control'];
const ENF = [{ kind: 'network-policy' }];

// ---------------------------------------------------------------------------
// checkAccessRules: the same rules over containment.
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
  return checkAccessRules(idx, tree, placements, file);
}
const lv = { trustLevels: LEVELS };

describe('checkAccessRules: access-rule-unenforced', () => {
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

describe('checkAccessRules: access-rule-violated', () => {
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

describe('checkAccessRules: access-rule-violated (cases ported from the deployment-file suite)', () => {
  const RAWN = [
    zn('p', { trust: 'platform', acceptsFrom: ['p'], enforcedBy: ENF, contains: ['db', 'b', 'x', 'y'] }),
    zn('t', { trust: 'tenant', contains: ['web', 'a', 'z'] }),
    ...['db', 'b', 'x', 'y', 'web', 'a', 'z'].map(sv),
  ];
  const violated = (f: Awaited<ReturnType<typeof runR>>) => f.filter((x) => x.ruleId === 'access-rule-violated');

  it('reports an edge from a denied zone, naming the zone', async () => {
    const f = await runR(RAWN, [edge('web', 'db')], lv);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      ruleId: 'access-rule-violated',
      severity: 'error',
      source: 'integrity',
      address: 'main:web',
      edgeKey: 'main:web→main:db',
      canvasId: 'main',
      file: '.archcanvas/main.yaml',
    });
    expect(f[0].message).toBe("main:web → main:db enters zone 'p', which accepts only from p, from zone 't'");
  });

  it('admits an edge inside the zone', async () => {
    expect(await runR(RAWN, [edge('db', 'b')], lv)).toEqual([]);
  });

  it('flags an unplaced source into a zone with an allow-list', async () => {
    const f = await runR([...RAWN, sv('free')], [edge('free', 'db')], lv);
    expect(f.map((x) => [x.ruleId, x.address])).toEqual([['access-rule-violated', 'main:free']]);
    expect(f[0].message).toContain('from an unplaced node');
  });

  it('checks edges that cross no trust boundary', async () => {
    const f = await runR(
      [
        zn('p', { trust: 'platform', contains: ['web-z', 'worker-z', 'db-z'] }),
        zn('web-z', { contains: ['web'] }),
        zn('worker-z', { contains: ['worker'] }),
        zn('db-z', { acceptsFrom: ['web-z'], enforcedBy: ENF, contains: ['db'] }),
        sv('web'),
        sv('worker'),
        sv('db'),
      ],
      [edge('web', 'db'), edge('worker', 'db')],
      lv,
    );
    expect(f.map((x) => [x.ruleId, x.address])).toEqual([['access-rule-violated', 'main:worker']]);
  });

  it('an empty acceptsFrom names the own trust domain in the message', async () => {
    const f = await runR(
      [zn('z', { acceptsFrom: [], enforcedBy: ENF, contains: ['db'] }), zn('s', { contains: ['web'] }), sv('db'), sv('web')],
      [edge('web', 'db')],
    );
    expect(f.map((x) => x.message)).toEqual([
      "main:web → main:db enters zone 'z', which accepts only its own trust domain, from zone 's'",
    ]);
  });

  it('a nested lower-trust zone may not reach its parent unless listed', async () => {
    const mk = (acceptsFrom: string[]) =>
      runR(
        [
          zn('operator', { trust: 'operator', acceptsFrom, enforcedBy: ENF, contains: ['op', 'svc', 'agent-pods'] }),
          zn('svc', { contains: ['helper'] }),
          zn('agent-pods', { trust: 'tenant', contains: ['agent'] }),
          sv('op'),
          sv('helper'),
          sv('agent'),
        ],
        [edge('helper', 'op'), edge('agent', 'op')],
        { trustLevels: ['tenant', 'operator'] },
      );
    expect(violated(await mk([])).map((x) => x.address)).toEqual(['main:agent']);
    expect(violated(await mk(['agent-pods']))).toEqual([]);
  });

  it('a rule on an ancestor applies to nested targets; reports once at the nearest', async () => {
    const f = violated(
      await runR(
        [
          zn('p', { trust: 'platform', acceptsFrom: ['p'], enforcedBy: ENF, contains: ['inner'] }),
          zn('inner', { acceptsFrom: ['p/none-such'], enforcedBy: ENF, contains: ['b'] }),
          zn('t', { trust: 'tenant', contains: ['a'] }),
          sv('a'),
          sv('b'),
        ],
        [edge('a', 'b')],
        lv,
      ),
    );
    expect(f).toHaveLength(1);
    expect(f[0].message).toContain("'p/inner'");
  });

  it('skips a target with no placement and an endpoint in conflict', async () => {
    const f = await runR(
      [
        zn('p', { acceptsFrom: [], enforcedBy: ENF, contains: ['db', 'x'] }),
        zn('q', { contains: ['x'] }),
        sv('a'),
        sv('db'),
        sv('x'),
        sv('free'),
      ],
      [edge('a', 'free'), edge('x', 'db')],
    );
    expect(violated(f)).toEqual([]);
  });

  it('sorts by from then to', async () => {
    const f = await runR(RAWN, [edge('z', 'x'), edge('a', 'y'), edge('a', 'b')], lv);
    expect(f.map((x) => x.edgeKey)).toEqual(['main:a→main:b', 'main:a→main:y', 'main:z→main:x']);
  });

  it('includes ports in the edge key and the message', async () => {
    const f = await runR(RAWN, [edge('web', 'db', 'out', 'in')], lv);
    expect(f[0].edgeKey).toBe('main:web#out→main:db#in');
    expect(f[0].message).toContain("main:web (port 'out') → main:db (port 'in')");
  });
});

describe('checkAccessRules: trust-zone-nested', () => {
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

  it('is silent for siblings under a trustless parent', async () => {
    const f = await runR(
      [zn('c', { contains: ['p', 't'] }), zn('p', { trust: 'platform', contains: [] }), zn('t', { trust: 'tenant', contains: [] })],
      [],
      lv,
    );
    expect(f).toEqual([]);
  });

  it('is silent when the outer zone has acceptsFrom', async () => {
    const f = await runR(
      [zn('p', { trust: 'platform', acceptsFrom: ['p'], enforcedBy: ENF, contains: ['t'] }), zn('t', { trust: 'tenant', contains: [] })],
      [],
      lv,
    );
    expect(f.filter((x) => x.ruleId === 'trust-zone-nested')).toEqual([]);
  });

  it('skips over a same-level ancestor to the nearest differing one', async () => {
    const f = await runR(
      [
        zn('p', { trust: 'platform', contains: ['t'] }),
        zn('t', { trust: 'tenant', contains: ['t2'] }),
        zn('t2', { trust: 'tenant', contains: [] }),
      ],
      [],
      lv,
    );
    const nested = f.filter((x) => x.ruleId === 'trust-zone-nested');
    expect(nested).toHaveLength(2);
    expect(nested[1].message).toContain("'p/t/t2'");
    expect(nested[1].message).toContain("'p'");
  });
});
