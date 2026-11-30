import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildDeploymentZoneTree } from '@/core/overlay/zones';
import { resolvePlacements, type Placement } from '@/core/overlay/placement';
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
  const r = resolvePlacements(index, tree, d);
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

describe('resolvePlacements', () => {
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
    return resolvePlacements(index, tree, d);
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
