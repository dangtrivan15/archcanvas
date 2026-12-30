import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildZoneTree } from '@/core/overlay/zones';
import { resolvePlacements } from '@/core/overlay/placement';
import { deriveCrossings } from '@/core/overlay/crossings';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import path from 'node:path';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { loadResolvedProject, type ProjectOpener } from '@/storage/extendsResolver';
import type { FileSystem } from '@/platform/fileSystem';
import { trustCrossingFindings } from '@/core/validation/trustCrossingRule';
import { fixtureOpener } from '../../../helpers/fixturePins';
import { stackRegistry } from '../../../helpers/stackTypes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);
const { registry } = createRegistry(loadBuiltins(), new Map());

const svc = (id: string, type = 'compute/service') => ({ id, type });
const edge = (from: string, to: string, extra: Record<string, unknown> = {}, fp?: string, tp?: string) => ({
  from: { node: from, ...(fp ? { port: fp } : {}) },
  to: { node: to, ...(tp ? { port: tp } : {}) },
  ...extra,
});
const levels = ['low', 'mid', 'high'];
const c = (from: string, to: string, direction: string, enforced = false, sources: string[] = []) => ({
  from,
  to,
  direction,
  enforced,
  sources,
});
const waf = { kind: 'waf', description: 'edge gateway' };

// ---------------------------------------------------------------------------
// deriveCrossings: crossings from containment in the resolved view.
// ---------------------------------------------------------------------------


async function deriveFrom(view: Awaited<ReturnType<typeof loadResolvedProject>>, reg = registry) {
  const index = buildProjectIndex(view.project);
  const file = view.project.root.filePath;
  const { tree } = buildZoneTree(index, view.project.root.data);
  const { placements } = resolvePlacements(index, tree);
  const r = deriveCrossings(index, tree, placements, reg, file);
  return { ...r, tree, file, ids: r.findings.map((f) => f.ruleId).sort() };
}

async function runR(files: Record<string, Record<string, unknown>>, reg = registry) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`archcanvas/${p}`, y(d)])));
  return deriveFrom(await loadResolvedProject(fs, null), reg);
}

const zn = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'zone/namespace', ...extra });
const mainR = (nodes: unknown[], edges: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  'main.yaml': { project: { name: 'T' }, nodes, edges, ...extra },
});
/** a sits in a low zone, b in a high zone. */
const lowHigh = (lowEnf: unknown[] = [], highEnf: unknown[] = [], nodes: unknown[] = [svc('a'), svc('b')]) => [
  zn('out', { trust: 'low', contains: ['a'], enforcedBy: lowEnf }),
  zn('in', { trust: 'high', contains: ['b'], enforcedBy: highEnf }),
  ...nodes,
];
const withLevels = { trustLevels: levels };

interface RCase {
  name: string;
  files: Record<string, Record<string, unknown>>;
  expect: { from: string; to: string; direction: string; enforced: boolean; sources: string[] }[];
  ids: string[];
}

const rCases: RCase[] = [
  { name: 'up', files: mainR(lowHigh(), [edge('a', 'b')], withLevels), expect: [c('main:a', 'main:b', 'up')], ids: [] },
  { name: 'down', files: mainR(lowHigh(), [edge('b', 'a')], withLevels), expect: [c('main:b', 'main:a', 'down')], ids: [] },
  {
    name: 'lateral',
    files: mainR(
      [zn('x', { trust: 'mid', contains: ['a'] }), zn('z', { trust: 'mid', contains: ['b'] }), svc('a'), svc('b')],
      [edge('a', 'b')],
      withLevels,
    ),
    expect: [c('main:a', 'main:b', 'lateral')],
    ids: [],
  },
  {
    name: 'unknown plus one trust-unassigned per node',
    files: mainR(
      [zn('out', { trust: 'low', contains: ['a'] }), zn('plain', { contains: ['b'] }), svc('a'), svc('b'), svc('d')],
      [edge('a', 'b'), edge('a', 'd')],
      withLevels,
    ),
    expect: [c('main:a', 'main:b', 'unknown'), c('main:a', 'main:d', 'unknown')],
    ids: ['trust-unassigned', 'trust-unassigned'],
  },
  {
    name: 'trust-unassigned once per node',
    files: mainR(
      [zn('out', { trust: 'low', contains: ['b'] }), zn('p', { contains: ['a', 'd'] }), svc('a'), svc('b'), svc('d')],
      [edge('a', 'b'), edge('d', 'b'), edge('b', 'a')],
      withLevels,
    ),
    expect: [c('main:a', 'main:b', 'unknown'), c('main:b', 'main:a', 'unknown'), c('main:d', 'main:b', 'unknown')],
    ids: ['trust-unassigned', 'trust-unassigned'],
  },
  {
    name: 'same trust zone is none',
    files: mainR([zn('z', { trust: 'low', contains: ['a', 'b'] }), svc('a'), svc('b')], [edge('a', 'b')], withLevels),
    expect: [],
    ids: [],
  },
  {
    name: 'no trust is none',
    files: mainR([zn('x', { contains: ['a'] }), zn('z', { contains: ['b'] }), svc('a'), svc('b')], [edge('a', 'b')]),
    expect: [],
    ids: [],
  },
  {
    name: 'zone entered enforces',
    files: mainR(lowHigh([], [waf]), [edge('a', 'b')], withLevels),
    expect: [c('main:a', 'main:b', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'zone left does not enforce',
    files: mainR(lowHigh([waf], []), [edge('a', 'b')], withLevels),
    expect: [c('main:a', 'main:b', 'up')],
    ids: [],
  },
  {
    name: 'the edge own enforcedBy enforces',
    files: mainR(lowHigh(), [edge('a', 'b', { enforcedBy: [waf] })], withLevels),
    expect: [c('main:a', 'main:b', 'up', true, ['edge'])],
    ids: [],
  },
  {
    name: 'trust-enforcer target enforces',
    files: mainR(lowHigh([], [], [svc('a'), svc('b', 'security/waf')]), [edge('a', 'b')], withLevels),
    expect: [c('main:a', 'main:b', 'up', true, ['node'])],
    ids: [],
  },
  {
    name: 'a ref node with a stray trust-enforcer type does not enforce',
    files: {
      ...mainR(lowHigh([], [], [svc('a'), { id: 'b', ref: 'b.yaml', type: 'security/waf' }]), [edge('a', 'b')], withLevels),
      'b.yaml': { nodes: [] },
    },
    expect: [c('main:a', 'main:b', 'up', false, [])],
    ids: [],
  },
  {
    name: 'zone, edge and node combine in that order',
    files: mainR(lowHigh([], [waf], [svc('a'), svc('b', 'security/waf')]), [edge('a', 'b', { enforcedBy: [waf] })], withLevels),
    expect: [c('main:a', 'main:b', 'up', true, ['zone', 'edge', 'node'])],
    ids: [],
  },
  {
    name: 'ports disambiguate two edges',
    files: mainR(
      lowHigh(),
      [edge('a', 'b', {}, 'p1', 'q'), edge('a', 'b', { enforcedBy: [waf] }, 'p2', 'q')],
      withLevels,
    ),
    expect: [c('main:a', 'main:b', 'up'), c('main:a', 'main:b', 'up', true, ['edge'])],
    ids: [],
  },
  {
    name: 'an allow-list zone that rejects an inner source enforces even though it contains it',
    files: mainR(
      [
        zn('hi', { trust: 'high', acceptsFrom: [], enforcedBy: [waf], contains: ['lo', 'b'] }),
        zn('lo', { trust: 'low', contains: ['a'] }),
        svc('a'),
        svc('b'),
      ],
      [edge('a', 'b')],
      withLevels,
    ),
    expect: [c('main:a', 'main:b', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'without acceptsFrom the containing zone does not enforce',
    files: mainR(
      [
        zn('hi', { trust: 'high', enforcedBy: [waf], contains: ['lo', 'b'] }),
        zn('lo', { trust: 'low', contains: ['a'] }),
        svc('a'),
        svc('b'),
      ],
      [edge('a', 'b')],
      withLevels,
    ),
    expect: [c('main:a', 'main:b', 'up')],
    ids: [],
  },
  {
    name: 'a conflicting endpoint is skipped',
    files: mainR(
      [zn('z1', { trust: 'low', contains: ['a'] }), zn('z2', { trust: 'high', contains: ['a'] }), zn('w', { trust: 'high', contains: ['b'] }), svc('a'), svc('b')],
      [edge('a', 'b')],
      withLevels,
    ),
    expect: [],
    ids: [],
  },
  {
    name: 'a zone node as the target is placed in itself',
    files: mainR([zn('out', { trust: 'low', contains: ['a'] }), zn('in', { trust: 'high', enforcedBy: [waf], contains: [] }), svc('a')], [edge('a', 'in')], withLevels),
    expect: [c('main:a', 'main:in', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'a zone node as the source is placed in itself',
    files: mainR([zn('out', { trust: 'low', contains: ['a'] }), zn('in', { trust: 'high', contains: [] }), svc('a')], [edge('in', 'a')], withLevels),
    expect: [c('main:in', 'main:a', 'down')],
    ids: [],
  },
  {
    name: 'an edge enforcedBy outside any crossing is unused',
    files: mainR(
      [zn('z', { trust: 'low', contains: ['a', 'b'] }), svc('a'), svc('b')],
      [edge('a', 'b', { enforcedBy: [waf] })],
      withLevels,
    ),
    expect: [],
    ids: ['edge-enforcement-unused'],
  },
  {
    name: 'an edge enforcedBy with no trust in play is unused',
    files: mainR([svc('a'), svc('b')], [edge('a', 'b', { enforcedBy: [waf] })]),
    expect: [],
    ids: ['edge-enforcement-unused'],
  },
];

describe('deriveCrossings with a downloaded official type', () => {
  it('a newer built-in auth-provider still enforces over an older downloaded copy without the tag', async () => {
    const builtin = loadBuiltins().get('security/auth-provider')!;
    expect(builtin.metadata.tags).toContain('trust-enforcer');
    const stale = {
      ...builtin,
      metadata: { ...builtin.metadata, version: '1.0.0', tags: ['auth', 'identity'] },
    };
    const { registry: reg } = createRegistry(loadBuiltins(), new Map(), null, new Map([['security/auth-provider', stale]]));
    const r = await runR(
      mainR(lowHigh([], [], [svc('a'), svc('b', 'security/auth-provider')]), [edge('a', 'b')], withLevels),
      reg,
    );
    expect(r.crossings.map((x) => x.enforced)).toEqual([true]);
    expect(r.crossings[0].enforcedBy.map((e) => e.source)).toEqual(['node']);
  });
});

describe('deriveCrossings with a stack type', () => {
  const stack = {
    id: 'b',
    type: 'test-stack/server',
    jobs: [
      { name: 'auth', type: 'security/auth-provider' },
      { name: 'orders-db', type: 'data/database' },
    ],
  };
  const into = (job: string) =>
    runR(mainR(lowHigh([], [], [svc('a'), stack]), [{ from: { node: 'a' }, to: { node: 'b', job } }], withLevels), stackRegistry());

  it('an arrow into a stack\'s auth-provider job is enforced by the node', async () => {
    const r = await into('auth');
    expect(r.crossings[0].enforcedBy).toContainEqual({
      source: 'node',
      node: 'main:b',
      type: 'security/auth-provider',
      job: 'auth',
      kind: 'trust-enforcer',
    });
  });

  it('an arrow into the same stack\'s database job is not enforced', async () => {
    const r = await into('orders-db');
    expect(r.crossings[0].enforced).toBe(false);
    const found = trustCrossingFindings(r.crossings, r.tree, r.file);
    expect(found).toHaveLength(1);
    expect(found[0].ruleId).toBe('trust-crossing-unenforced');
  });

  it('a job-less enforcer written with a versioned type names it as written', async () => {
    const r = await runR(
      mainR(lowHigh([], [], [svc('a'), svc('b', 'security/auth-provider@^1.0.0')]), [edge('a', 'b')], withLevels),
      stackRegistry(),
    );
    expect(r.crossings[0].enforcedBy).toStrictEqual([
      { source: 'node', node: 'main:b', type: 'security/auth-provider@^1.0.0', kind: 'trust-enforcer' },
    ]);
  });

  it('a crossing names the job it enters', async () => {
    const r = await into('orders-db');
    expect(r.crossings[0].toJob).toBe('orders-db');
  });
});

describe('deriveCrossings', () => {
  it.each(rCases)('$name', async (cs) => {
    const r = await runR(cs.files);
    expect(
      r.crossings.map((x) => ({
        from: x.from,
        to: x.to,
        direction: x.direction,
        enforced: x.enforced,
        sources: x.enforcedBy.map((e) => e.source),
      })),
    ).toEqual(cs.expect);
    expect(r.ids).toEqual(cs.ids);
  });

  it('a crossing carries zones, trust zones and the canvas file', async () => {
    const r = await runR(mainR(lowHigh(), [edge('a', 'b', { protocol: 'HTTPS', label: 'go' }, 'p', 'q')], withLevels));
    expect(r.crossings).toEqual([
      {
        canvas: 'main',
        file: 'archcanvas/main.yaml',
        from: 'main:a',
        to: 'main:b',
        fromPort: 'p',
        toPort: 'q',
        protocol: 'HTTPS',
        label: 'go',
        fromZone: 'out',
        toZone: 'in',
        fromTrustZone: 'out',
        toTrustZone: 'in',
        direction: 'up',
        enforcedBy: [],
        enforced: false,
      },
    ]);
  });

  it('keeps each enforcement entry fields and the zone that enforces', async () => {
    const r = await runR(
      mainR(lowHigh([], [{ kind: 'waf', description: 'gw', decision: 'docs/adr/1.md' }]), [edge('a', 'b')], withLevels),
    );
    expect(r.crossings[0].enforcedBy).toEqual([
      { source: 'zone', zone: 'in', kind: 'waf', description: 'gw', decision: 'docs/adr/1.md' },
    ]);
  });

  it('edge-enforcement-unused names the source, the edge key and the canvas file, with no deployment', async () => {
    const r = await runR(
      mainR([zn('z', { trust: 'low', contains: ['a', 'b'] }), svc('a'), svc('b')], [edge('a', 'b', { enforcedBy: [waf] }, 'p', 'q')], withLevels),
    );
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      ruleId: 'edge-enforcement-unused',
      severity: 'warning',
      source: 'integrity',
      file: 'archcanvas/main.yaml',
      canvasId: 'main',
      address: 'main:a',
      edgeKey: 'main:a#p→main:b#q',
    });
    expect(r.findings[0]).not.toHaveProperty('deployment');
  });

  it('findings on a subsystem canvas carry that canvas file', async () => {
    const r = await runR({
      ...mainR([zn('z', { trust: 'low', contains: ['svc'] }), { id: 'svc', ref: 'svc.yaml' }], [], withLevels),
      'svc.yaml': { nodes: [svc('w1'), svc('w2')], edges: [edge('w1', 'w2', { enforcedBy: [waf] })] },
    });
    expect(r.findings[0]).toMatchObject({ ruleId: 'edge-enforcement-unused', file: 'archcanvas/svc.yaml', canvasId: 'svc' });
  });

  it('trust-unassigned carries the file of the node canvas and no deployment', async () => {
    const r = await runR(mainR([zn('out', { trust: 'low', contains: ['a'] }), svc('a'), svc('d')], [edge('a', 'd')], withLevels));
    expect(r.findings[0]).toMatchObject({ ruleId: 'trust-unassigned', file: 'archcanvas/main.yaml', address: 'main:d' });
    expect(r.findings[0]).not.toHaveProperty('deployment');
  });

  it('skips an edge whose endpoint sits in a failed canvas', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': y(
        mainR(lowHigh([], [], [svc('a'), svc('b'), { id: 'bad', ref: 'bad.yaml' }]), [edge('a', 'bad')], withLevels)['main.yaml'],
      ),
      'archcanvas/bad.yaml': 'nodes: [unclosed',
    });
    const r = await deriveFrom(await loadResolvedProject(fs, null));
    expect(r.crossings).toEqual([]);
  });

  describe('trustCrossingFindings', () => {
    it('reports an unenforced crossing from the tree, with the canvas file and no deployment', async () => {
      const r = await runR(mainR(lowHigh(), [edge('a', 'b')], withLevels));
      const [f] = trustCrossingFindings(r.crossings, r.tree, r.file);
      expect(f).toMatchObject({
        ruleId: 'trust-crossing-unenforced',
        severity: 'critical',
        file: 'archcanvas/main.yaml',
        message: 'main:a → main:b crosses from out (low) into in (high) with no enforcement',
      });
      expect(f).not.toHaveProperty('deployment');
    });

    it('is quiet for an edge-enforced crossing', async () => {
      const r = await runR(mainR(lowHigh(), [edge('a', 'b', { enforcedBy: [waf] })], withLevels));
      expect(trustCrossingFindings(r.crossings, r.tree, r.file)).toEqual([]);
    });
  });
});

// --- inheritance through extends ------------------------------------------

function memChain(base: Record<string, unknown>, ext: Record<string, unknown>) {
  const baseFs = new InMemoryFileSystem('base');
  baseFs.seed({ 'archcanvas/main.yaml': y(base) });
  const fs = new InMemoryFileSystem('ext');
  fs.seed({ 'archcanvas/main.yaml': y({ extends: 'base', projects: { base: { path: 'base' } }, ...ext }) });
  const open: ProjectOpener = async ({ entry }) => {
    if ((entry as { path?: string }).path !== 'base') throw new Error('no project found there');
    return baseFs as FileSystem;
  };
  return loadResolvedProject(fs as FileSystem, open);
}

describe('deriveCrossings through extends', () => {
  const baseWith = (edgeExtra: Record<string, unknown>) => ({
    project: { name: 'Base' },
    nodes: [svc('a'), svc('b')],
    edges: [edge('a', 'b', edgeExtra)],
  });
  const zones = { trustLevels: levels, nodes: [zn('out', { add: true, trust: 'low', contains: ['a'] }), zn('in', { add: true, trust: 'high', contains: ['b'] })] };

  it('a base edge enforcedBy counts as enforcement in the extension', async () => {
    const r = await deriveFrom(await memChain(baseWith({ enforcedBy: [waf] }), zones));
    expect(r.crossings.map((x) => [x.from, x.to, x.direction, x.enforcedBy.map((e) => e.source)])).toEqual([
      ['main:a', 'main:b', 'up', ['edge']],
    ]);
    expect(r.ids).toEqual([]);
  });

  it('the same base edge without enforcedBy is an unenforced crossing', async () => {
    const r = await deriveFrom(await memChain(baseWith({}), zones));
    expect(r.crossings[0].enforced).toBe(false);
  });

  it('a base edge enforcedBy that crosses nothing in the extension is unused', async () => {
    const r = await deriveFrom(
      await memChain(baseWith({ enforcedBy: [waf] }), {
        trustLevels: levels,
        nodes: [zn('z', { add: true, trust: 'low', contains: ['a', 'b'] })],
      }),
    );
    expect(r.ids).toEqual(['edge-enforcement-unused']);
  });
});

// --- the extends fixtures ---------------------------------------------------

const EXT_FIXTURES = path.resolve(__dirname, '../../../fixtures/format-v1/extends');
const fixture = async (name: string) =>
  deriveFrom(await loadResolvedProject(new NodeFileSystem(path.join(EXT_FIXTURES, name)), fixtureOpener));
const shape = (cr: Awaited<ReturnType<typeof fixture>>['crossings']) =>
  cr.map((x) => [x.from, x.to, x.direction, x.enforcedBy.map((e) => (e.source === 'zone' ? `zone:${e.zone}:${e.kind}` : e.source === 'edge' ? `edge:${e.kind}` : e.source))]);

describe('extends fixtures', () => {
  it('local has no crossings', async () => {
    const r = await fixture('local');
    expect(r.crossings).toEqual([]);
  });

  it('cluster: api -> agent-runtime is down, enforced by zone cluster/tenant; agent-runtime -> object-store is up, enforced by the edge', async () => {
    const r = await fixture('cluster');
    expect(shape(r.crossings)).toEqual([
      ['main:agent-runtime', 'main:object-store', 'up', ['edge:presigned-url']],
      ['main:api', 'main:agent-runtime', 'down', ['zone:cluster/tenant:network-policy']],
    ]);
    expect(r.crossings.every((x) => x.enforced)).toBe(true);
    expect(trustCrossingFindings(r.crossings, r.tree, r.file)).toEqual([]);
    expect(r.ids).toEqual([]);
  });

  it('remote-worker: agent-runtime -> edge-waf is up and node-enforced; api -> agent-runtime is down and unenforced at info; edge-waf -> object-store is no crossing', async () => {
    const r = await fixture('remote-worker');
    expect(shape(r.crossings)).toEqual([
      ['main:agent-runtime', 'main:edge-waf', 'up', ['node']],
      ['main:api', 'main:agent-runtime', 'down', []],
    ]);
    expect(r.crossings.some((x) => x.from === 'main:edge-waf')).toBe(false);
    const found = trustCrossingFindings(r.crossings, r.tree, r.file);
    expect(found.map((f) => [f.ruleId, f.severity, f.address])).toEqual([['trust-crossing-unenforced', 'info', 'main:api']]);
    expect(r.ids).toEqual([]);
  });
});


describe('deriveCrossings: callback edges', () => {
  it('counts a callback edge and marks the crossing; a plain edge has no callback key', async () => {
    const r = await runR(mainR(lowHigh(), [edge('a', 'b', { callback: true }), edge('b', 'a')], withLevels));
    const up = r.crossings.find((x) => x.from === 'main:a');
    const down = r.crossings.find((x) => x.from === 'main:b');
    expect(up).toMatchObject({ direction: 'up', callback: true });
    expect(down).toBeDefined();
    expect('callback' in down!).toBe(false);
  });
});
