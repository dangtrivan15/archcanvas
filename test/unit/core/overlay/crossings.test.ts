import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildDeploymentZoneTree } from '@/core/overlay/zones';
import { resolveDeploymentPlacements } from '@/core/overlay/placement';
import { deriveCrossings } from '@/core/overlay/crossings';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';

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
