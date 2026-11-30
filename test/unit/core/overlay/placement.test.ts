import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject } from '@/storage/fileResolver';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildDeploymentZoneTree, buildZoneTree } from '@/core/overlay/zones';
import { resolveDeploymentPlacements, resolvePlacements, type Placement } from '@/core/overlay/placement';
import type { LoadedDeployment } from '@/storage/deploymentLoader';
import { Deployment } from '@/types/deploymentSchema';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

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
  const r = resolveDeploymentPlacements(index, tree, d);
  return { placements: r.placements, ids: r.findings.map((f) => f.ruleId).sort(), findings: r.findings };
}

const svcProject = {
  'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'svc', ref: 'svc.yaml' }, { id: 'api', type: 'compute/service' }] },
  'svc.yaml': { nodes: [{ id: 'worker', type: 'compute/worker' }] },
};
const deepProject = {
  'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'a', ref: 'a.yaml' }] },
  'a.yaml': { nodes: [{ id: 'b', ref: 'b.yaml' }] },
  'b.yaml': { nodes: [{ id: 'leaf', type: 'compute/service' }] },
};
const diamondProject = {
  'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }] },
  'a.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
  'b.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
  'shared.yaml': { nodes: [{ id: 'leaf', type: 'compute/service' }] },
};

interface Case {
  name: string;
  files: Record<string, Record<string, unknown>>;
  dep: Record<string, unknown>;
  expect: Record<string, Placement>;
  ids: string[];
}

const cases: Case[] = [
  {
    name: 'explicit',
    files: svcProject,
    dep: { zones: [{ id: 'z', place: ['main:api'] }] },
    expect: { 'main:api': { zone: 'z', via: 'explicit' } },
    ids: ['node-unplaced', 'node-unplaced'],
  },
  {
    name: 'inherited from own canvas',
    files: svcProject,
    dep: { zones: [{ id: 'z', place: ['svc'] }] },
    expect: { 'svc:worker': { zone: 'z', via: 'inherited:svc' } },
    ids: ['node-unplaced'],
  },
  {
    name: 'inherited from grandparent',
    files: deepProject,
    dep: { zones: [{ id: 'z', place: ['a'] }] },
    expect: { 'b:leaf': { zone: 'z', via: 'inherited:a' }, 'main:a': { zone: 'z', via: 'explicit' } },
    ids: [],
  },
  {
    name: 'node beats canvas',
    files: svcProject,
    dep: { zones: [{ id: 'x', place: ['svc'] }, { id: 'n', place: ['svc:worker'] }] },
    expect: { 'svc:worker': { zone: 'n', via: 'explicit' } },
    ids: ['node-unplaced'],
  },
  {
    name: 'ref-node entry equals canvas entry, inherited by subtree',
    files: svcProject,
    dep: { zones: [{ id: 'z', place: ['main:svc'] }] },
    expect: {
      'main:svc': { zone: 'z', via: 'explicit' },
      'svc:worker': { zone: 'z', via: 'inherited:main:svc' },
    },
    ids: ['node-unplaced'],
  },
  {
    name: 'default',
    files: svcProject,
    dep: { default: 'd', zones: [{ id: 'd' }] },
    expect: { 'main:api': { zone: 'd', via: 'default' } },
    ids: [],
  },
  {
    name: 'unplaced',
    files: svcProject,
    dep: { zones: [{ id: 'z', place: ['main:api'] }] },
    expect: { 'svc:worker': { via: 'unplaced' } },
    ids: ['node-unplaced', 'node-unplaced'],
  },
  {
    name: 'empty deployment has no node-unplaced',
    files: svcProject,
    dep: { zones: [] },
    expect: { 'main:api': { via: 'unplaced' } },
    ids: [],
  },
  {
    name: 'same node in two zones conflicts',
    files: svcProject,
    dep: { zones: [{ id: 'a', place: ['main:api'] }, { id: 'b', place: ['main:api'] }] },
    expect: { 'main:api': { via: 'conflict' } },
    ids: ['node-unplaced', 'node-unplaced', 'placement-conflict'],
  },
  {
    name: 'diamond with different zones conflicts',
    files: diamondProject,
    dep: { zones: [{ id: 'a', place: ['a'] }, { id: 'b', place: ['b'] }] },
    expect: { 'shared:leaf': { via: 'conflict' } },
    ids: ['placement-conflict', 'placement-conflict', 'placement-conflict'],
  },
  {
    name: 'diamond with the same zone is fine',
    files: diamondProject,
    dep: { zones: [{ id: 'z', place: ['a', 'b'] }] },
    expect: { 'shared:leaf': { zone: 'z', via: 'inherited:a' } },
    ids: [],
  },
  {
    name: 'a shallower chain wins over a deeper one',
    files: diamondProject,
    dep: { zones: [{ id: 'near', place: ['shared'] }, { id: 'far', place: ['a'] }] },
    expect: { 'shared:leaf': { zone: 'near', via: 'inherited:shared' } },
    ids: ['node-unplaced'],
  },
  {
    name: 'unresolvable entry',
    files: svcProject,
    dep: { zones: [{ id: 'z', place: ['nope', 'main:ghost'] }] },
    expect: { 'main:api': { via: 'unplaced' } },
    ids: ['node-unplaced', 'node-unplaced', 'node-unplaced', 'placement-unresolved', 'placement-unresolved'],
  },
  {
    name: 'trust-less sub-zone reports the parent trust zone',
    files: svcProject,
    dep: {
      trustLevels: ['low'],
      zones: [{ id: 'p', trust: 'low', zones: [{ id: 'sub', place: ['main:api'] }] }],
    },
    expect: { 'main:api': { zone: 'p/sub', trustZone: 'p', trust: 'low', via: 'explicit' } },
    ids: ['node-unplaced', 'node-unplaced'],
  },
];

describe('resolveDeploymentPlacements (deployment path)', () => {
  it.each(cases)('$name', async (c) => {
    const r = await run(c.files, c.dep);
    for (const [addr, p] of Object.entries(c.expect)) expect(r.placements.get(addr)).toEqual(p);
    expect(r.ids).toEqual(c.ids);
  });

  it('an unknown default is treated as no default and not reported here', async () => {
    const r = await run(svcProject, { default: 'ghost', zones: [{ id: 'z' }] });
    expect(r.placements.get('main:api')).toEqual({ via: 'unplaced' });
    expect(r.ids.every((i) => i === 'node-unplaced')).toBe(true);
  });

  it('findings carry deployment, file and address', async () => {
    const r = await run(svcProject, { zones: [{ id: 'z', place: ['main:api'] }] });
    expect(r.findings[0]).toMatchObject({
      source: 'integrity',
      deployment: 'prod',
      file: '.archcanvas/deployments/prod.yaml',
      address: 'main:svc',
    });
  });
});

describe('a canvas that failed to load', () => {
  async function runRaw(raw: Record<string, unknown>) {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': y({
        project: { name: 'T' },
        nodes: [{ id: 'api', type: 'compute/service' }, { id: 'svc', ref: 'svc.yaml' }],
      }),
      '.archcanvas/svc.yaml': 'nodes: [unclosed',
    });
    const index = buildProjectIndex(await loadProject(fs));
    const d = dep(raw);
    const { tree } = buildDeploymentZoneTree(d);
    return resolveDeploymentPlacements(index, tree, d);
  }

  it('skips place entries into it and does not warn that its ref node is unplaced', async () => {
    const { placements, findings } = await runRaw({
      zones: [
        { id: 'high', place: ['main:api'] },
        { id: 'low', place: ['svc:worker', 'svc'] },
      ],
    });
    expect(findings).toEqual([]);
    expect(placements.get('main:api')?.via).toBe('explicit');
    expect(placements.get('main:svc')?.via).toBe('unplaced');
  });

  it('still reports an entry that misses for another reason', async () => {
    const { findings } = await runRaw({ zones: [{ id: 'z', place: ['main:api', 'nowhere:x'] }] });
    expect(findings.map((f) => [f.ruleId, f.address])).toEqual([['placement-unresolved', 'nowhere:x']]);
  });
});

// ---------------------------------------------------------------------------
// resolvePlacements: from containment.
// ---------------------------------------------------------------------------

async function runContained(files: Record<string, Record<string, unknown>>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`.archcanvas/${p}`, y(d)])));
  const view = await loadResolvedProject(fs, null, new Map());
  const index = buildProjectIndex(view.project);
  const file = view.project.root.filePath;
  const { tree } = buildZoneTree(index, view.project.root.data, file);
  const r = resolvePlacements(index, tree, file);
  return { placements: r.placements, ids: r.findings.map((f) => f.ruleId).sort(), findings: r.findings };
}

const svc = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'compute/service', ...extra });
const zn = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'zone/namespace', ...extra });
const mainOf = (nodes: unknown[], extra: Record<string, unknown> = {}) => ({
  'main.yaml': { project: { name: 'T' }, nodes, ...extra },
});

interface CCase {
  name: string;
  files: Record<string, Record<string, unknown>>;
  expect: Record<string, Placement>;
  ids: string[];
}

const subFile = { 'svc.yaml': { nodes: [svc('worker')] } };
const containedCases: CCase[] = [
  {
    name: 'contained on its own canvas',
    files: mainOf([zn('z', { contains: ['api'] }), svc('api')]),
    expect: { 'main:api': { zone: 'z', via: 'contained' } },
    ids: [],
  },
  {
    name: 'nested: innermost zone wins and the trust zone is above it',
    files: mainOf(
      [zn('outer', { trust: 'low', contains: ['inner', 'api'] }), zn('inner', { contains: ['api'] }), svc('api')],
      { trustLevels: ['low'] },
    ),
    expect: { 'main:api': { zone: 'outer/inner', trustZone: 'outer', trust: 'low', via: 'contained' } },
    ids: [],
  },
  {
    name: 'inherited through a ref node listed in a zone',
    files: { ...mainOf([zn('z', { contains: ['svc'] }), { id: 'svc', ref: 'svc.yaml' }]), ...subFile },
    expect: {
      'main:svc': { zone: 'z', via: 'contained' },
      'svc:worker': { zone: 'z', via: 'inherited:main:svc' },
    },
    ids: [],
  },
  {
    name: 'a zone ref node holds its subsystem',
    files: { ...mainOf([{ id: 'svc', ref: 'svc.yaml', trust: 'low' }]), ...subFile },
    expect: { 'svc:worker': { zone: 'svc', trustZone: 'svc', trust: 'low', via: 'inherited:main:svc' } },
    ids: [],
  },
  {
    name: 'inherited through two levels reports the ref node the zone holds',
    files: {
      ...mainOf([zn('z', { contains: ['a'] }), { id: 'a', ref: 'a.yaml' }]),
      'a.yaml': { nodes: [{ id: 'b', ref: 'b.yaml' }] },
      'b.yaml': { nodes: [svc('leaf')] },
    },
    expect: { 'b:leaf': { zone: 'z', via: 'inherited:main:a' } },
    ids: [],
  },
  {
    name: 'a closer zone on the subsystem canvas beats the inherited one',
    files: {
      ...mainOf([zn('far', { contains: ['svc'] }), { id: 'svc', ref: 'svc.yaml' }]),
      'svc.yaml': { nodes: [zn('near', { contains: ['worker'] }), svc('worker')] },
    },
    expect: { 'svc:worker': { zone: 'far/near', via: 'contained' } },
    ids: [],
  },
  {
    name: 'default',
    files: mainOf([zn('d', { contains: [] }), svc('api')], { default: 'd' }),
    expect: { 'main:api': { zone: 'd', via: 'default' } },
    ids: [],
  },
  {
    name: 'unplaced warns when trust is in use',
    files: mainOf([zn('z', { trust: 'low', contains: ['api'] }), svc('api'), svc('loose')], { trustLevels: ['low'] }),
    expect: { 'main:loose': { via: 'unplaced' }, 'main:api': { zone: 'z', trustZone: 'z', trust: 'low', via: 'contained' } },
    ids: ['node-unplaced'],
  },
  {
    name: 'unplaced is quiet when no trust is in use',
    files: mainOf([zn('z', { contains: ['api'] }), svc('api'), svc('loose')]),
    expect: { 'main:loose': { via: 'unplaced' } },
    ids: [],
  },
  {
    name: 'two zones holding a node, neither inside the other, conflict',
    files: mainOf([zn('a', { contains: ['api'] }), zn('b', { contains: ['api'] }), svc('api')]),
    expect: { 'main:api': { via: 'conflict' } },
    ids: ['placement-conflict'],
  },
  {
    name: 'diamond with different parent placements conflicts',
    files: {
      ...mainOf([zn('za', { contains: ['a'] }), zn('zb', { contains: ['b'] }), { id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }]),
      'a.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
      'b.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
      'shared.yaml': { nodes: [svc('leaf')] },
    },
    expect: { 'shared:leaf': { via: 'conflict' } },
    ids: expect.any(Array) as unknown as string[],
  },
  {
    name: 'diamond with the same zone is fine',
    files: {
      ...mainOf([zn('z', { contains: ['a', 'b'] }), { id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }]),
      'a.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
      'b.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
      'shared.yaml': { nodes: [svc('leaf')] },
    },
    expect: { 'shared:leaf': { zone: 'z', via: expect.stringMatching(/^inherited:main:[ab]$/) as unknown as 'contained' } },
    ids: [],
  },
  {
    name: 'a trustless top-level zone under the default picks up the default trust',
    files: mainOf(
      [zn('d', { trust: 'low' }), zn('free', { contains: ['api'] }), svc('api')],
      { default: 'd', trustLevels: ['low'] },
    ),
    expect: { 'main:api': { zone: 'd/free', trustZone: 'd', trust: 'low', via: 'contained' } },
    ids: [],
  },
  {
    name: 'zones are placed as themselves and get no findings',
    files: mainOf([zn('outer', { contains: ['inner'] }), zn('inner', { trust: 'low' })], { trustLevels: ['low'] }),
    expect: {
      'main:outer': { zone: 'outer', via: 'unplaced' },
      'main:inner': { zone: 'outer/inner', trustZone: 'outer/inner', trust: 'low', via: 'contained' },
    },
    ids: [],
  },
];

describe('resolvePlacements: from containment', () => {
  it.each(containedCases)('$name', async (c) => {
    const r = await runContained(c.files);
    for (const [addr, p] of Object.entries(c.expect)) expect(r.placements.get(addr)).toEqual(p);
    if (c.name.startsWith('diamond with different')) expect(r.ids).toContain('placement-conflict');
    else expect(r.ids).toEqual(c.ids);
  });

  it('every node of the view gets a placement', async () => {
    const r = await runContained({ ...mainOf([zn('z', { contains: ['svc'] }), { id: 'svc', ref: 'svc.yaml' }, svc('api')]), ...subFile });
    expect([...r.placements.keys()].sort()).toEqual(['main:api', 'main:svc', 'main:z', 'svc:worker']);
  });

  it('findings carry the canvas file and the node address, and no deployment', async () => {
    const r = await runContained(mainOf([zn('a', { contains: ['api'] }), zn('b', { contains: ['api'] }), svc('api')]));
    expect(r.findings[0]).toMatchObject({ source: 'integrity', file: '.archcanvas/main.yaml', address: 'main:api' });
    expect(r.findings[0]).not.toHaveProperty('deployment');
  });
});
