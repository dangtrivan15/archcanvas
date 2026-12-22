import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildZoneTree } from '@/core/overlay/zones';
import { resolvePlacements, type Placement } from '@/core/overlay/placement';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

// ---------------------------------------------------------------------------
// resolvePlacements: from containment.
// ---------------------------------------------------------------------------

async function runContained(files: Record<string, Record<string, unknown>>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`archcanvas/${p}`, y(d)])));
  const view = await loadResolvedProject(fs, null);
  const index = buildProjectIndex(view.project);
  const { tree } = buildZoneTree(index, view.project.root.data);
  const r = resolvePlacements(index, tree);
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
    expect(r.findings[0]).toMatchObject({ source: 'integrity', file: 'archcanvas/main.yaml', address: 'main:api' });
    expect(r.findings[0]).not.toHaveProperty('deployment');
  });
});

describe('resolvePlacements: no catch-all', () => {
  it('a root default key is ignored', async () => {
    const r = await runContained(mainOf([zn('host', { trust: 'op' }), svc('api')], { default: 'host', trustLevels: ['op'] }));
    expect(r.placements.get('main:api')).toEqual({ via: 'unplaced' });
    expect(r.ids).toEqual(['node-unplaced']);
  });

  it('a trustless top-level zone stays top-level', async () => {
    const r = await runContained(
      mainOf([zn('rack', { contains: ['api'] }), zn('host', { trust: 'op' }), svc('api')], { trustLevels: ['op'] }),
    );
    expect(r.placements.get('main:api')).toEqual({ zone: 'rack', via: 'contained' });
    const unplaced = r.findings.filter((f) => f.ruleId === 'node-unplaced');
    expect(unplaced).toHaveLength(1);
    expect(unplaced[0].message).toBe(
      "Node 'main:api' is in no trust zone; list it, or a zone that holds it, in a trusted zone's contains",
    );
    expect(r.findings.some((f) => f.address === 'main:rack')).toBe(false);
  });

  it('an inherited node whose ref node sits in a trustless zone is in no trust zone', async () => {
    const r = await runContained({
      ...mainOf(
        [zn('rack', { contains: ['svc'] }), { id: 'svc', ref: 'svc.yaml' }, zn('host', { trust: 'op' })],
        { trustLevels: ['op'] },
      ),
      ...subFile,
    });
    expect(r.placements.get('svc:worker')).toMatchObject({ zone: 'rack', via: 'inherited:main:svc' });
    const f = r.findings.find((x) => x.ruleId === 'node-unplaced' && x.address === 'svc:worker');
    expect(f?.message).toBe("Node 'svc:worker' is in no trust zone; list it, or a zone that holds it, in a trusted zone's contains");
  });

  it('no trust in the project, no warning', async () => {
    const r = await runContained(mainOf([zn('rack', { contains: ['api'] }), zn('host'), svc('api')]));
    expect(r.findings).toEqual([]);
  });
});

describe('resolvePlacements: a canvas that failed to load', () => {
  it('does not say a ref node of a failed canvas is in no trust zone', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': y(
        mainOf(
          [zn('rack', { contains: ['svc'] }), { id: 'svc', ref: 'svc.yaml' }, zn('host', { trust: 'op' })],
          { trustLevels: ['op'] },
        )['main.yaml'],
      ),
      'archcanvas/svc.yaml': 'nodes: [unclosed',
    });
    const view = await loadResolvedProject(fs, null);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    const { placements, findings } = resolvePlacements(index, tree);
    expect(placements.get('main:svc')).toMatchObject({ zone: 'rack', via: 'contained' });
    expect(findings.filter((f) => f.address === 'main:svc')).toEqual([]);
  });

  it('does not warn that its ref node is unplaced', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': y(
        mainOf(
          [zn('z', { trust: 'low', contains: ['api'] }), svc('api'), { id: 'svc', ref: 'svc.yaml' }, svc('lone')],
          { trustLevels: ['low'] },
        )['main.yaml'],
      ),
      'archcanvas/svc.yaml': 'nodes: [unclosed',
    });
    const view = await loadResolvedProject(fs, null);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    const { placements, findings } = resolvePlacements(index, tree);
    expect(placements.get('main:api')).toMatchObject({ zone: 'z', via: 'contained' });
    expect(placements.get('main:svc')?.via).toBe('unplaced');
    expect(findings.map((f) => f.address)).toEqual(['main:lone']);
  });
});
