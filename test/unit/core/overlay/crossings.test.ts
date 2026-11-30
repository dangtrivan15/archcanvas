import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildDeploymentZoneTree, buildZoneTree } from '@/core/overlay/zones';
import { resolveDeploymentPlacements, resolvePlacements } from '@/core/overlay/placement';
import { deriveCrossings, deriveCrossingsResolved } from '@/core/overlay/crossings';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { loadResolvedProject, type ProjectOpener } from '@/storage/extendsResolver';
import type { FileSystem } from '@/platform/fileSystem';
import { trustCrossingFindingsResolved } from '@/core/validation/trustCrossingRule';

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

async function run(files: Record<string, Record<string, unknown>>, raw: Record<string, unknown>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`.archcanvas/${p}`, y(d)])));
  const index = buildProjectIndex(await loadProject(fs));
  const d = dep(raw);
  const { tree } = buildDeploymentZoneTree(d);
  const { placements } = resolveDeploymentPlacements(index, tree, d);
  return deriveCrossings(index, tree, placements, d, registry);
}

const svc = (id: string, type = 'compute/service') => ({ id, type });
const edge = (from: string, to: string, extra: Record<string, unknown> = {}, fp?: string, tp?: string) => ({
  from: { node: from, ...(fp ? { port: fp } : {}) },
  to: { node: to, ...(tp ? { port: tp } : {}) },
  ...extra,
});
const proj = (nodes: unknown[], edges: unknown[]) => ({
  'main.yaml': { project: { name: 'T' }, nodes, edges },
});
const levels = ['low', 'mid', 'high'];
const twoZones = (lowEnf: unknown[] = [], highEnf: unknown[] = []) => ({
  trustLevels: levels,
  zones: [
    { id: 'out', trust: 'low', place: ['main:a'], enforcedBy: lowEnf },
    { id: 'in', trust: 'high', place: ['main:b'], enforcedBy: highEnf },
  ],
});
const ab = proj([svc('a'), svc('b')], [edge('a', 'b')]);
const ba = proj([svc('a'), svc('b')], [edge('b', 'a')]);

interface Case {
  name: string;
  files: Record<string, Record<string, unknown>>;
  dep: Record<string, unknown>;
  /** One entry per derived crossing, in output order. */
  expect: { from: string; to: string; direction: string; enforced: boolean; sources: string[] }[];
  ids: string[];
}
const c = (from: string, to: string, direction: string, enforced = false, sources: string[] = []) => ({
  from,
  to,
  direction,
  enforced,
  sources,
});
const waf = { kind: 'waf', description: 'edge gateway' };

const cases: Case[] = [
  { name: 'up', files: ab, dep: twoZones(), expect: [c('main:a', 'main:b', 'up')], ids: [] },
  { name: 'down', files: ba, dep: twoZones(), expect: [c('main:b', 'main:a', 'down')], ids: [] },
  {
    name: 'lateral',
    files: ab,
    dep: {
      trustLevels: levels,
      zones: [
        { id: 'x', trust: 'mid', place: ['main:a'] },
        { id: 'z', trust: 'mid', place: ['main:b'] },
      ],
    },
    expect: [c('main:a', 'main:b', 'lateral')],
    ids: [],
  },
  {
    name: 'unknown plus one trust-unassigned',
    files: proj([svc('a'), svc('b'), svc('d')], [edge('a', 'b'), edge('a', 'd')]),
    dep: { trustLevels: levels, zones: [{ id: 'out', trust: 'low', place: ['main:a'] }, { id: 'plain', place: ['main:b'] }] },
    expect: [c('main:a', 'main:b', 'unknown'), c('main:a', 'main:d', 'unknown')],
    // d is unplaced (node-unplaced is Task 10's); b and d each lack trust, reported once each
    ids: ['trust-unassigned', 'trust-unassigned'],
  },
  {
    name: 'trust-unassigned once per node',
    files: proj([svc('a'), svc('b'), svc('d')], [edge('a', 'b'), edge('d', 'b'), edge('b', 'a')]),
    dep: { trustLevels: levels, zones: [{ id: 'out', trust: 'low', place: ['main:b'] }, { id: 'p', place: ['main:a', 'main:d'] }] },
    expect: [
      c('main:a', 'main:b', 'unknown'),
      c('main:b', 'main:a', 'unknown'),
      c('main:d', 'main:b', 'unknown'),
    ],
    ids: ['trust-unassigned', 'trust-unassigned'],
  },
  {
    name: 'same zone is none',
    files: ab,
    dep: { trustLevels: levels, zones: [{ id: 'z', trust: 'low', place: ['main:a', 'main:b'] }] },
    expect: [],
    ids: [],
  },
  {
    name: 'no trust is none',
    files: ab,
    dep: { zones: [{ id: 'x', place: ['main:a'] }, { id: 'z', place: ['main:b'] }] },
    expect: [],
    ids: [],
  },
  {
    name: 'zone entered enforces',
    files: ab,
    dep: twoZones([], [waf]),
    expect: [c('main:a', 'main:b', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'zone left does not enforce',
    files: ab,
    dep: twoZones([waf], []),
    expect: [c('main:a', 'main:b', 'up')],
    ids: [],
  },
  {
    name: 'crossing note enforces',
    files: ab,
    dep: { ...twoZones(), crossings: [{ edge: { from: 'main:a', to: 'main:b' }, enforcedBy: [waf] }] },
    expect: [c('main:a', 'main:b', 'up', true, ['crossing'])],
    ids: [],
  },
  {
    name: 'trust-enforcer target enforces',
    files: proj([svc('a'), svc('b', 'security/waf')], [edge('a', 'b')]),
    dep: twoZones(),
    expect: [c('main:a', 'main:b', 'up', true, ['node'])],
    ids: [],
  },
  {
    name: 'a ref node with a stray trust-enforcer type does not enforce',
    files: {
      'main.yaml': { project: { name: 'T' }, nodes: [svc('a'), { id: 'b', ref: 'b.yaml', type: 'security/waf' }], edges: [edge('a', 'b')] },
      'b.yaml': { nodes: [] },
    },
    dep: twoZones(),
    expect: [c('main:a', 'main:b', 'up', false, [])],
    ids: [],
  },
  {
    name: 'all three combine',
    files: proj([svc('a'), svc('b', 'security/waf')], [edge('a', 'b')]),
    dep: { ...twoZones([], [waf]), crossings: [{ edge: { from: 'main:a', to: 'main:b' }, enforcedBy: [waf] }] },
    expect: [c('main:a', 'main:b', 'up', true, ['zone', 'crossing', 'node'])],
    ids: [],
  },
  {
    name: 'ports disambiguate two edges',
    files: proj([svc('a'), svc('b')], [edge('a', 'b', {}, 'p1', 'q'), edge('a', 'b', {}, 'p2', 'q')]),
    dep: { ...twoZones(), crossings: [{ edge: { from: 'main:a', to: 'main:b', fromPort: 'p2' }, enforcedBy: [waf] }] },
    expect: [c('main:a', 'main:b', 'up'), c('main:a', 'main:b', 'up', true, ['crossing'])],
    ids: [],
  },
  {
    name: 'a stale note',
    files: ab,
    dep: { ...twoZones(), crossings: [{ edge: { from: 'main:a', to: 'main:zzz' }, enforcedBy: [waf] }] },
    expect: [c('main:a', 'main:b', 'up')],
    ids: ['crossing-note-stale'],
  },
  {
    name: 'a note on a non-crossing edge is stale',
    files: ab,
    dep: {
      trustLevels: levels,
      zones: [{ id: 'z', trust: 'low', place: ['main:a', 'main:b'] }],
      crossings: [{ edge: { from: 'main:a', to: 'main:b' }, enforcedBy: [waf] }],
    },
    expect: [],
    ids: ['crossing-note-stale'],
  },
  {
    name: 'a canvas-form note matches a ref-node endpoint',
    files: {
      'main.yaml': { project: { name: 'T' }, nodes: [svc('a'), { id: 'wl', ref: 'wl.yaml' }], edges: [edge('a', 'wl')] },
      'wl.yaml': { nodes: [svc('w')] },
    },
    dep: {
      trustLevels: levels,
      zones: [{ id: 'out', trust: 'low', place: ['main:a'] }, { id: 'in', trust: 'high', place: ['wl'] }],
      crossings: [{ edge: { from: 'main:a', to: 'wl' }, enforcedBy: [waf] }],
    },
    expect: [c('main:a', 'main:wl', 'up', true, ['crossing'])],
    ids: [],
  },
  {
    name: 'a ref-node-form note matches a ref-node endpoint',
    files: {
      'main.yaml': { project: { name: 'T' }, nodes: [svc('a'), { id: 'wl', ref: 'wl.yaml' }], edges: [edge('a', 'wl')] },
      'wl.yaml': { nodes: [svc('w')] },
    },
    dep: {
      trustLevels: levels,
      zones: [{ id: 'out', trust: 'low', place: ['main:a'] }, { id: 'in', trust: 'high', place: ['wl'] }],
      crossings: [{ edge: { from: 'main:a', to: 'main:wl' }, enforcedBy: [waf] }],
    },
    expect: [c('main:a', 'main:wl', 'up', true, ['crossing'])],
    ids: [],
  },
  {
    name: 'a coarse edge and a fine @ref edge each derive a crossing',
    files: {
      'main.yaml': {
        project: { name: 'T' },
        nodes: [svc('a'), { id: 'wl', ref: 'wl.yaml' }],
        edges: [edge('a', 'wl'), edge('a', '@wl/w')],
      },
      'wl.yaml': { nodes: [svc('w')] },
    },
    dep: {
      trustLevels: levels,
      zones: [{ id: 'out', trust: 'low', place: ['main:a'] }, { id: 'in', trust: 'high', place: ['wl'] }],
    },
    expect: [c('main:a', 'main:wl', 'up'), c('main:a', 'wl:w', 'up')],
    ids: [],
  },
  {
    name: 'zones[].decision never counts as enforcement',
    files: ab,
    dep: {
      trustLevels: levels,
      zones: [
        { id: 'out', trust: 'low', place: ['main:a'] },
        { id: 'in', trust: 'high', place: ['main:b'], decision: 'docs/adr-1.md' },
      ],
    },
    expect: [c('main:a', 'main:b', 'up')],
    ids: [],
  },
  {
    name: 'an outer zone with acceptsFrom enforces a crossing from a nested lower-trust zone',
    files: ab,
    dep: {
      trustLevels: levels,
      zones: [
        {
          id: 'cluster',
          trust: 'high',
          acceptsFrom: ['cluster'],
          enforcedBy: [waf],
          place: ['main:b'],
          zones: [{ id: 'sandbox', trust: 'low', place: ['main:a'] }],
        },
      ],
    },
    expect: [c('main:a', 'main:b', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'a zone both entered and governing contributes once',
    files: ab,
    dep: {
      trustLevels: levels,
      zones: [
        { id: 'out', trust: 'low', place: ['main:a'] },
        { id: 'in', trust: 'high', acceptsFrom: ['in'], enforcedBy: [waf], place: ['main:b'] },
      ],
    },
    expect: [c('main:a', 'main:b', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'a cross-scope edge',
    files: {
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'svc', ref: 'svc.yaml' }, svc('a')], edges: [edge('a', '@svc/w')] },
      'svc.yaml': { nodes: [svc('w')] },
    },
    dep: {
      trustLevels: levels,
      zones: [{ id: 'out', trust: 'low', place: ['main:a'] }, { id: 'in', trust: 'high', place: ['svc:w'] }],
    },
    expect: [c('main:a', 'svc:w', 'up')],
    ids: [],
  },
  {
    name: 'an edge to a ref node uses the subtree placement',
    files: {
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'svc', ref: 'svc.yaml' }, svc('a')], edges: [edge('a', 'svc')] },
      'svc.yaml': { nodes: [svc('w')] },
    },
    dep: {
      trustLevels: levels,
      zones: [{ id: 'out', trust: 'low', place: ['main:a'] }, { id: 'in', trust: 'high', enforcedBy: [waf], place: ['svc'] }],
    },
    expect: [c('main:a', 'main:svc', 'up', true, ['zone'])],
    ids: [],
  },
  {
    name: 'a conflicted endpoint is skipped',
    files: ab,
    dep: {
      trustLevels: levels,
      zones: [
        { id: 'x', trust: 'low', place: ['main:a'] },
        { id: 'y', trust: 'high', place: ['main:a', 'main:b'] },
      ],
    },
    expect: [],
    ids: [],
  },
  {
    name: 'output is sorted by from, to, then ports',
    files: proj([svc('a'), svc('b'), svc('d')], [edge('d', 'b'), edge('a', 'b', {}, 'p2'), edge('a', 'b', {}, 'p1')]),
    dep: { trustLevels: levels, zones: [{ id: 'out', trust: 'low', place: ['main:a', 'main:d'] }, { id: 'in', trust: 'high', place: ['main:b'] }] },
    expect: [c('main:a', 'main:b', 'up'), c('main:a', 'main:b', 'up'), c('main:d', 'main:b', 'up')],
    ids: [],
  },
];

describe('deriveCrossings', () => {
  it.each(cases)('$name', async (tc) => {
    const { crossings, findings } = await run(tc.files, tc.dep);
    expect(
      crossings.map((x) => ({
        from: x.from,
        to: x.to,
        direction: x.direction,
        enforced: x.enforced,
        sources: x.enforcedBy.map((e) => e.source),
      })),
    ).toEqual(tc.expect);
    expect(findings.map((f) => f.ruleId).sort()).toEqual([...tc.ids].sort());
  });

  it('an unplaced source with a placed target: direction unknown, fromZone omitted, one trust-unassigned', async () => {
    const { crossings, findings } = await run(ab, { trustLevels: levels, zones: [{ id: 'in', trust: 'high', place: ['main:b'] }] });
    expect(crossings).toHaveLength(1);
    expect(crossings[0].direction).toBe('unknown');
    expect('fromZone' in crossings[0]).toBe(false);
    expect(crossings[0]).toMatchObject({ toZone: 'in', toTrustZone: 'in' });
    expect(findings.filter((f) => f.ruleId === 'trust-unassigned')).toHaveLength(1);
  });

  it('orders ports within one pair', async () => {
    const { crossings } = await run(
      proj([svc('a'), svc('b')], [edge('a', 'b', {}, 'p2'), edge('a', 'b', {}, 'p1')]),
      twoZones(),
    );
    expect(crossings.map((x) => x.fromPort)).toEqual(['p1', 'p2']);
  });

  it('carries zones, trust zones, protocol and label', async () => {
    const { crossings } = await run(proj([svc('a'), svc('b')], [edge('a', 'b', { protocol: 'https', label: 'call' })]), twoZones());
    expect(crossings[0]).toMatchObject({
      canvas: 'main', fromZone: 'out', toZone: 'in', fromTrustZone: 'out', toTrustZone: 'in', protocol: 'https', label: 'call',
    });
  });

  it('records the entering zone path and entry fields', async () => {
    const { crossings } = await run(ab, twoZones([], [{ kind: 'waf', description: 'gw', decision: 'docs/a.md' }]));
    expect(crossings[0].enforcedBy).toEqual([{ source: 'zone', zone: 'in', kind: 'waf', description: 'gw', decision: 'docs/a.md' }]);
  });
});

describe('a canvas that failed to load', () => {
  async function runRaw(mainEdges: unknown[], raw: Record<string, unknown>) {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': y({
        project: { name: 'T' },
        nodes: [svc('api'), { id: 'svc', ref: 'svc.yaml' }],
        edges: mainEdges,
      }),
      '.archcanvas/svc.yaml': 'nodes: [unclosed',
    });
    const index = buildProjectIndex(await loadProject(fs));
    const d = dep(raw);
    const { tree } = buildDeploymentZoneTree(d);
    const { placements } = resolveDeploymentPlacements(index, tree, d);
    return deriveCrossings(index, tree, placements, d, registry);
  }

  const RAW = {
    trustLevels: levels,
    zones: [
      { id: 'high', trust: 'high', place: ['main:api'] },
      { id: 'low', trust: 'low', place: ['svc'] },
    ],
  };

  it('a crossing note into it is not stale', async () => {
    const r = await runRaw([edge('api', '@svc/worker')], {
      ...RAW,
      crossings: [{ edge: { from: 'main:api', to: 'svc:worker' }, enforcedBy: [{ kind: 'mtls' }] }],
    });
    expect(r.findings).toEqual([]);
  });

  it('an edge to its ref node derives no crossing and no trust-unassigned', async () => {
    const r = await runRaw([edge('api', 'svc')], RAW);
    expect(r.crossings).toEqual([]);
    expect(r.findings).toEqual([]);
  });

  it('a note whose endpoints both resolve is still stale when nothing matches', async () => {
    const r = await runRaw([], { ...RAW, crossings: [{ edge: { from: 'main:api', to: 'main:api' }, enforcedBy: [] }] });
    expect(r.findings.map((f) => f.ruleId)).toEqual(['crossing-note-stale']);
  });
});

// ---------------------------------------------------------------------------
// deriveCrossingsResolved: crossings from containment in the resolved view.
// ---------------------------------------------------------------------------


async function deriveFrom(view: Awaited<ReturnType<typeof loadResolvedProject>>) {
  const index = buildProjectIndex(view.project);
  const file = view.project.root.filePath;
  const { tree } = buildZoneTree(index, view.project.root.data, file);
  const { placements } = resolvePlacements(index, tree, file);
  const r = deriveCrossingsResolved(index, tree, placements, registry, file);
  return { ...r, tree, file, ids: r.findings.map((f) => f.ruleId).sort() };
}

async function runR(files: Record<string, Record<string, unknown>>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`.archcanvas/${p}`, y(d)])));
  return deriveFrom(await loadResolvedProject(fs, null, new Map()));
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

describe('deriveCrossingsResolved', () => {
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
        file: '.archcanvas/main.yaml',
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
      file: '.archcanvas/main.yaml',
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
    expect(r.findings[0]).toMatchObject({ ruleId: 'edge-enforcement-unused', file: '.archcanvas/svc.yaml', canvasId: 'svc' });
  });

  it('trust-unassigned carries the file of the node canvas and no deployment', async () => {
    const r = await runR(mainR([zn('out', { trust: 'low', contains: ['a'] }), svc('a'), svc('d')], [edge('a', 'd')], withLevels));
    expect(r.findings[0]).toMatchObject({ ruleId: 'trust-unassigned', file: '.archcanvas/main.yaml', address: 'main:d' });
    expect(r.findings[0]).not.toHaveProperty('deployment');
  });

  it('skips an edge whose endpoint sits in a failed canvas', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': y(
        mainR(lowHigh([], [], [svc('a'), svc('b'), { id: 'bad', ref: 'bad.yaml' }]), [edge('a', 'bad')], withLevels)['main.yaml'],
      ),
      '.archcanvas/bad.yaml': 'nodes: [unclosed',
    });
    const r = await deriveFrom(await loadResolvedProject(fs, null, new Map()));
    expect(r.crossings).toEqual([]);
  });

  describe('trustCrossingFindingsResolved', () => {
    it('reports an unenforced crossing from the tree, with the canvas file and no deployment', async () => {
      const r = await runR(mainR(lowHigh(), [edge('a', 'b')], withLevels));
      const [f] = trustCrossingFindingsResolved(r.crossings, r.tree, r.file);
      expect(f).toMatchObject({
        ruleId: 'trust-crossing-unenforced',
        severity: 'critical',
        file: '.archcanvas/main.yaml',
        message: 'main:a → main:b crosses from out (low) into in (high) with no enforcement',
      });
      expect(f).not.toHaveProperty('deployment');
    });

    it('is quiet for an edge-enforced crossing', async () => {
      const r = await runR(mainR(lowHigh(), [edge('a', 'b', { enforcedBy: [waf] })], withLevels));
      expect(trustCrossingFindingsResolved(r.crossings, r.tree, r.file)).toEqual([]);
    });
  });
});

// --- inheritance through extends ------------------------------------------

function memChain(base: Record<string, unknown>, ext: Record<string, unknown>) {
  const baseFs = new InMemoryFileSystem('base');
  baseFs.seed({ '.archcanvas/main.yaml': y(base) });
  const fs = new InMemoryFileSystem('ext');
  fs.seed({ '.archcanvas/main.yaml': y({ extends: 'base', projects: { base: { path: 'base' } }, ...ext }) });
  const open: ProjectOpener = async ({ declaredPath }) => (declaredPath === 'base' ? (baseFs as FileSystem) : null);
  return loadResolvedProject(fs as FileSystem, open, new Map());
}

describe('deriveCrossingsResolved through extends', () => {
  const baseWith = (edgeExtra: Record<string, unknown>) => ({
    project: { name: 'Base' },
    nodes: [svc('a'), svc('b')],
    edges: [edge('a', 'b', edgeExtra)],
  });
  const zones = { trustLevels: levels, nodes: [zn('out', { trust: 'low', contains: ['a'] }), zn('in', { trust: 'high', contains: ['b'] })] };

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
        nodes: [zn('z', { trust: 'low', contains: ['a', 'b'] })],
      }),
    );
    expect(r.ids).toEqual(['edge-enforcement-unused']);
  });
});

// --- the extends fixtures ---------------------------------------------------

const EXT_FIXTURES = path.resolve(__dirname, '../../../fixtures/format-v1/extends');
const fixtureOpener: ProjectOpener = async ({ declaredPath, from }) => {
  const dir = path.resolve(from.getPath()!, declaredPath);
  return existsSync(path.join(dir, '.archcanvas', 'main.yaml')) ? new NodeFileSystem(dir) : null;
};
const fixture = async (name: string) =>
  deriveFrom(await loadResolvedProject(new NodeFileSystem(path.join(EXT_FIXTURES, name)), fixtureOpener, new Map()));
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
    expect(trustCrossingFindingsResolved(r.crossings, r.tree, r.file)).toEqual([]);
    expect(r.ids).toEqual([]);
  });

  it('remote-worker: agent-runtime -> edge-waf is up and node-enforced; api -> agent-runtime is down and unenforced at info; edge-waf -> object-store is no crossing', async () => {
    const r = await fixture('remote-worker');
    expect(shape(r.crossings)).toEqual([
      ['main:agent-runtime', 'main:edge-waf', 'up', ['node']],
      ['main:api', 'main:agent-runtime', 'down', []],
    ]);
    expect(r.crossings.some((x) => x.from === 'main:edge-waf')).toBe(false);
    const found = trustCrossingFindingsResolved(r.crossings, r.tree, r.file);
    expect(found.map((f) => [f.ruleId, f.severity, f.address])).toEqual([['trust-crossing-unenforced', 'info', 'main:api']]);
    expect(r.ids).toEqual([]);
  });
});
