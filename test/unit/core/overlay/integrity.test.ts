import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { stringify } from 'yaml';
import type { FileSystem } from '@/platform/fileSystem';
import { loadResolvedProject, type ProjectOpener } from '@/storage/extendsResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { buildZoneTree } from '@/core/overlay/zones';
import { checkIntegrity, normalizeRepoPath } from '@/core/overlay/integrity';
import { fixtureOpener } from '../../../helpers/fixturePins';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);
const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'compute/service', ...extra });

async function run(
  main: Record<string, unknown>,
  opts: { files?: Record<string, string>; extra?: Record<string, Record<string, unknown>> } = {},
) {
  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': y({ project: { name: 'P' }, ...main }),
    ...Object.fromEntries(Object.entries(opts.extra ?? {}).map(([p, d]) => [`archcanvas/${p}`, y(d)])),
    ...(opts.files ?? {}),
  });
  const view = await loadResolvedProject(fs, null);
  const index = buildProjectIndex(view.project);
  const { tree } = buildZoneTree(index, view.project.root.data);
  return { fs, findings: await checkIntegrity(view, index, tree) };
}

describe('a ref node with a stray type key', () => {
  it('is not checked as an inline node', async () => {
    const { findings } = await run(
      { nodes: [{ id: 'sub', ref: 'sub.yaml', type: 'zone/cluster' }] },
      { extra: { 'sub.yaml': { nodes: [] } } },
    );
    expect(findings.filter((f) => f.ruleId.endsWith('wrong-layer'))).toEqual([]);
  });
});

describe('normalizeRepoPath', () => {
  it.each([
    ['a/../b', 'b'],
    ['../x', null],
    ['/etc/x', null],
    ['./src/', 'src'],
    ['a/./b', 'a/b'],
    ['a/../../x', null],
  ])('%s -> %s', (input, out) => {
    expect(normalizeRepoPath(input)).toBe(out);
  });
});

describe('checkIntegrity: canvas content', () => {
  const cases: [string, () => ReturnType<typeof run>, string, string, Record<string, unknown>][] = [
    [
      'node-id-duplicate',
      () => run({ nodes: [node('a'), node('a')] }),
      'node-id-duplicate',
      'error',
      { file: 'archcanvas/main.yaml', canvasId: 'main', address: 'main:a' },
    ],
    [
      'edge-endpoint-missing',
      () => run({ nodes: [node('a')], edges: [{ from: { node: 'a' }, to: { node: 'ghost' } }] }),
      'edge-endpoint-missing',
      'error',
      { file: 'archcanvas/main.yaml', canvasId: 'main', address: 'main:a', edgeKey: 'main:a→main:ghost' },
    ],
    [
      'address-unsafe-id (node)',
      () => run({ nodes: [node('a b')] }),
      'address-unsafe-id',
      'warning',
      { canvasId: 'main', address: 'main:a b' },
    ],
    [
      'coderef-missing',
      () => run({ nodes: [node('a', { codeRefs: ['src/nope.ts'] })] }),
      'coderef-missing',
      'warning',
      { canvasId: 'main', address: 'main:a', file: 'archcanvas/main.yaml' },
    ],
    [
      'coderef-outside-root',
      () => run({ nodes: [node('a', { codeRefs: ['../x'] })] }),
      'coderef-outside-root',
      'warning',
      { canvasId: 'main', address: 'main:a' },
    ],
  ];

  it.each(cases)('%s', async (_n, make, ruleId, severity, loc) => {
    const { findings } = await make();
    const hits = findings.filter((f) => f.ruleId === ruleId);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ severity, source: 'integrity', ...loc });
  });

  it('a clean project yields no findings', async () => {
    const { findings } = await run(
      { nodes: [node('a', { codeRefs: ['src/'] }), node('b')], edges: [{ from: { node: 'a' }, to: { node: 'b' } }] },
      { files: { 'src/x.ts': '' } },
    );
    expect(findings).toEqual([]);
  });

  it('a URL decision is skipped', async () => {
    const { findings } = await run({
      nodes: [node('z', { contains: [], decision: 'https://example.com/adr', enforcedBy: [{ kind: 'k', decision: 'http://x/y' }] })],
    });
    expect(findings).toEqual([]);
  });

  it('an outside-root zone decision is coderef-outside-root', async () => {
    const { findings } = await run({ nodes: [node('z', { contains: [], decision: '/etc/adr.md' })] });
    expect(findings.map((f) => [f.ruleId, f.address])).toEqual([['coderef-outside-root', 'main:z']]);
  });

  it('a directory codeRef exists, and a nested a/../b is fine', async () => {
    const { findings } = await run(
      { nodes: [node('a', { codeRefs: ['src/', 'a/../src/x.ts'] })] },
      { files: { 'src/x.ts': '' } },
    );
    expect(findings).toEqual([]);
  });

  it('an entity codeRef is checked, and canvas codeRefs too', async () => {
    const { findings } = await run({ codeRefs: ['gone.ts'], entities: [{ name: 'E', codeRefs: ['gone2.ts'] }] });
    expect(findings.map((f) => f.ruleId)).toEqual(['coderef-missing', 'coderef-missing']);
    expect(findings.map((f) => f.message).sort()).toEqual([
      "codeRef 'gone.ts' does not exist",
      "codeRef on entity 'E' 'gone2.ts' does not exist",
    ]);
  });

  it('an outside-root path never reaches fs.exists', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/main.yaml': y({ project: { name: 'P' }, nodes: [node('a', { codeRefs: ['../x', '/etc/x', 'a/../../y'] })] }) });
    const spy = vi.spyOn(fs, 'exists');
    const view = await loadResolvedProject(fs, null);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    const findings = await checkIntegrity(view, index, tree);
    expect(findings.map((f) => f.ruleId)).toEqual(['coderef-outside-root', 'coderef-outside-root', 'coderef-outside-root']);
    expect(spy).not.toHaveBeenCalled();
  });

  it('edge-endpoint-missing names the whole edge and anchors on the surviving end', async () => {
    const { findings } = await run({ nodes: [node('a')], edges: [{ from: { node: 'ghost' }, to: { node: 'a' } }] });
    expect(findings).toHaveLength(1);
    expect(findings[0].address).toBe('main:a');
    expect(findings[0].message).toBe("Edge 'ghost' -> 'a' in canvas 'main': endpoint 'ghost' names no node");
  });

  it('edge-endpoint-missing with both ends missing has no address', async () => {
    const { findings } = await run({ nodes: [node('a')], edges: [{ from: { node: 'x' }, to: { node: 'y' } }] });
    expect(findings).toHaveLength(2);
    for (const f of findings) {
      expect(f.address).toBeUndefined();
      expect(f.message).toMatch(/^Edge 'x' -> 'y' in canvas 'main': endpoint '[xy]' names no node$/);
    }
  });

  it('cross-scope @ endpoints are not reported here', async () => {
    const { findings } = await run({ nodes: [node('a')], edges: [{ from: { node: 'a' }, to: { node: '@nope/x' } }] });
    expect(findings.filter((f) => f.ruleId === 'edge-endpoint-missing')).toEqual([]);
  });

  it('emits no wrong-layer findings for zone-typed nodes', async () => {
    const { findings } = await run({ nodes: [{ id: 'a', type: 'zone/cluster' }] });
    expect(findings.filter((f) => f.ruleId.endsWith('wrong-layer'))).toEqual([]);
  });

  it('orders findings by canvas, then node', async () => {
    const { findings } = await run(
      { nodes: [node('a x', { codeRefs: ['m1'] }), node('b y'), { id: 'sub', ref: 'sub.yaml' }] },
      { extra: { 'sub.yaml': { nodes: [node('c d')] } } },
    );
    expect(findings.map((f) => f.address ?? f.canvasId)).toEqual(['main:a x', 'main:a x', 'main:b y', 'sub:c d']);
  });
});

describe('checkIntegrity', () => {
  const ys = (d: Record<string, unknown>) => stringify(d);
  const mem = (name: string, files: Record<string, string>) => {
    const fs = new InMemoryFileSystem(name);
    fs.seed(files);
    return fs as FileSystem;
  };

  const baseMain: Record<string, unknown> = {
    apiVersion: 'v1',
    project: { name: 'Base' },
    trustLevels: ['low'],
    nodes: [
      node('bad', { codeRefs: ['nope/bad.ts'] }),
      node('enr', { codeRefs: ['src/enr.ts'] }),
      node('a'),
      node('b'),
      node('zb', { trust: 'low', decision: 'docs/adr.md' }),
      node('zc', { trust: 'low' }),
      { id: 'svc', ref: 'svc.yaml' },
    ],
    edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
  };
  const baseSvc = { apiVersion: 'v1', id: 'svc', type: 'compute/service', nodes: [node('worker')] };

  async function run(selfMain: Record<string, unknown>, selfFiles: Record<string, string> = {}) {
    const base = mem('base', {
      'archcanvas/main.yaml': ys(baseMain),
      'archcanvas/svc.yaml': ys(baseSvc),
      'docs/adr.md': '# adr',
      'src/enr.ts': '',
    });
    const self = mem('self', {
      'archcanvas/main.yaml': ys({ apiVersion: 'v1', extends: 'base-x', projects: { 'base-x': { path: 'base' } }, ...selfMain }),
      ...selfFiles,
    });
    const open: ProjectOpener = async () => base;
    const view = await loadResolvedProject(self, open);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    return checkIntegrity(view, index, tree);
  }
  const ids = (fs: { ruleId: string; address?: string }[], rule: string) =>
    fs.filter((f) => f.ruleId === rule).map((f) => f.address);

  it('reports only what self touched: an enriched node, not an untouched base node', async () => {
    const f = await run({ nodes: [{ id: 'enr', codeRefs: ['nope/enr.ts'] }] });
    expect(ids(f, 'coderef-missing')).toEqual(['main:enr']);
    expect(f.find((x) => x.ruleId === 'coderef-missing')!.file).toBe('archcanvas/main.yaml');
  });

  it('a path set by the base is checked in the base folder; set by the patch, in the patch folder', async () => {
    const f = await run({
      nodes: [
        { id: 'zb', displayName: 'Zone B' },
        { id: 'zc', decision: 'docs/adr.md' },
      ],
    });
    expect(ids(f, 'decision-missing')).toEqual(['main:zc']);
  });

  it('a codeRef kept from the base on an enriched node passes against the base folder', async () => {
    const f = await run({ nodes: [{ id: 'enr', displayName: 'Enriched' }] });
    expect(ids(f, 'coderef-missing')).toEqual([]);
  });

  it('edge enforcedBy: missing decision and unresolved enforcer node', async () => {
    const f = await run({
      edges: [{ from: { node: 'a' }, to: { node: 'b' }, enforcedBy: [{ kind: 'x', decision: 'docs/adr.md', node: 'main:ghost' }] }],
    });
    expect(f.filter((x) => x.ruleId === 'decision-missing')).toHaveLength(1);
    expect(f.filter((x) => x.ruleId === 'enforcer-node-unresolved')).toHaveLength(1);
  });

  it('zone enforcedBy: unresolved enforcer node on an enriched zone', async () => {
    const f = await run({ nodes: [{ id: 'zb', enforcedBy: [{ kind: 'x', node: 'main:ghost' }] }] });
    expect(f.filter((x) => x.ruleId === 'enforcer-node-unresolved')).toHaveLength(1);
  });

  it('self-written canvas-level codeRefs in an extending project are checked', async () => {
    const f = await run({ codeRefs: ['nope/root.ts'] });
    const hits = f.filter((x) => x.ruleId === 'coderef-missing' && x.address === undefined);
    expect(hits).toHaveLength(1);
    expect(hits[0].message).toContain('nope/root.ts');
    expect(hits[0].file).toBe('archcanvas/main.yaml');
  });

  it('inherited canvas-level codeRefs are not reported in the extending project', async () => {
    baseMain.codeRefs = ['nope/base-root.ts'];
    try {
      const f = await run({ nodes: [{ id: 'enr', displayName: 'E' }] });
      expect(f.filter((x) => x.ruleId === 'coderef-missing')).toEqual([]);
    } finally {
      delete baseMain.codeRefs;
    }
  });

  it('does not report a path a base wrote', async () => {
    const enr = (baseMain.nodes as { id: string; codeRefs: string[] }[]).find((n) => n.id === 'enr')!;
    const kept = enr.codeRefs;
    enr.codeRefs = ['src/missing.ts'];
    try {
      const f = await run({ nodes: [{ id: 'enr', displayName: 'Enriched' }] });
      expect(ids(f, 'coderef-missing')).toEqual([]);
    } finally {
      enr.codeRefs = kept;
    }
  });

  it('still reports a path this project wrote', async () => {
    const f = await run({ nodes: [{ id: 'enr', codeRefs: ['src/nope.ts'] }] });
    expect(ids(f, 'coderef-missing')).toEqual(['main:enr']);
  });

  it('a finding on a patched subsystem names the canvas by its resolved file (validateProject maps it)', async () => {
    const f = await run(
      { nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] },
      { 'archcanvas/svc-patch.yaml': ys({ nodes: [{ id: 'worker', codeRefs: ['nope/w.ts'] }] }) },
    );
    const hit = f.find((x) => x.ruleId === 'coderef-missing')!;
    expect(hit.address).toBe('svc:worker');
    expect(hit.file).toBe('archcanvas/svc.yaml');
  });

  it('an added node is reported with its unsafe id and outside-root path', async () => {
    const f = await run({ nodes: [node('bad id', { add: true, codeRefs: ['../x'] })] });
    expect(ids(f, 'address-unsafe-id')).toEqual(['main:bad id']);
    expect(ids(f, 'coderef-outside-root')).toEqual(['main:bad id']);
  });

  it('in a project with no extends everything is reported', async () => {
    const fs = mem('p', { 'archcanvas/main.yaml': ys(baseMain) });
    const view = await loadResolvedProject(fs, null);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    const f = await checkIntegrity(view, index, tree);
    expect(ids(f, 'coderef-missing').sort()).toEqual(['main:bad', 'main:enr']);
    expect(ids(f, 'decision-missing')).toEqual(['main:zb']);
  });
});

describe('checkIntegrity: jobs', () => {
  const job = (name: string, extra: Record<string, unknown> = {}) => ({ type: 'data/database', name, ...extra });
  const pg = (jobs: unknown[]) => node('pg', { type: 'test-stack/server', jobs });

  it('two jobs with one name give job-name-duplicate (error)', async () => {
    const { findings } = await run({ nodes: [pg([job('db'), job('db'), job('other')])] });
    const dup = findings.filter((f) => f.ruleId === 'job-name-duplicate');
    expect(dup).toHaveLength(1);
    expect(dup[0]).toMatchObject({
      severity: 'error',
      message: "Node 'pg' has more than one job named 'db' in canvas 'main'",
      address: 'main:pg',
    });
  });

  it("a job's missing codeRef gives coderef-missing", async () => {
    const { findings } = await run({ nodes: [pg([job('db', { codeRefs: ['src/gone.ts'] })])] });
    const f = findings.filter((x) => x.ruleId === 'coderef-missing');
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe("codeRef 'src/gone.ts' does not exist");
  });

  it("a job's outside-root codeRef gives coderef-outside-root", async () => {
    const { findings } = await run({ nodes: [pg([job('db', { codeRefs: ['../x.ts'] })])] });
    expect(findings.some((x) => x.ruleId === 'coderef-outside-root')).toBe(true);
  });

  /** The findings of a project extending a base whose main.yaml has `baseNodes`; `selfNodes` is the patch's. */
  async function runExtending(baseNodes: unknown[], selfNodes: unknown[]) {
    const ys = (d: Record<string, unknown>) => stringify(d);
    const mem = (name: string, files: Record<string, string>) => {
      const fs = new InMemoryFileSystem(name);
      fs.seed(files);
      return fs as FileSystem;
    };
    const base = mem('base', {
      'archcanvas/main.yaml': ys({ apiVersion: 'v1', project: { name: 'Base' }, nodes: baseNodes }),
      'src/db.ts': '',
    });
    const self = mem('self', {
      'archcanvas/main.yaml': ys({ apiVersion: 'v1', extends: 'app', projects: { app: { path: 'base' } }, nodes: selfNodes }),
    });
    const view = await loadResolvedProject(self, async () => base);
    expect(view.issues).toEqual([]);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    return checkIntegrity(view, index, tree);
  }

  it('a patch that appends a job whose name the base uses gives job-name-duplicate in the extending project', async () => {
    const findings = await runExtending(
      [pg([job('db', { codeRefs: ['src/db.ts'] })])],
      [{ id: 'pg', jobs: { append: [job('db')] } }],
    );
    expect(findings.filter((f) => f.ruleId === 'job-name-duplicate').map((f) => f.address)).toEqual(['main:pg']);
    // The base's job codeRef exists only in the base folder and resolves from there.
    expect(findings.filter((f) => f.ruleId === 'coderef-missing')).toEqual([]);
  });

  it("an extending project that only enriches a node is not charged with the base's duplicate job names", async () => {
    const findings = await runExtending([pg([job('db'), job('db')])], [{ id: 'pg', displayName: 'PG' }]);
    expect(findings.filter((f) => f.ruleId === 'job-name-duplicate')).toEqual([]);
  });

  it('a patch that replaces the jobs list, or adds a node, owns its duplicate names', async () => {
    const replaced = await runExtending([pg([job('db')])], [{ id: 'pg', jobs: [job('db'), job('db')] }]);
    expect(replaced.filter((f) => f.ruleId === 'job-name-duplicate').map((f) => f.address)).toEqual(['main:pg']);
    const added = await runExtending([pg([job('db')])], [{ ...pg([job('db'), job('db')]), id: 'pg2', add: true }]);
    expect(added.filter((f) => f.ruleId === 'job-name-duplicate').map((f) => f.address)).toEqual(['main:pg2']);
  });
});

describe('checkIntegrity: nested zones', () => {
  // `inner` sits in `outer`, so its path is 'outer/inner' while its id is 'inner'.
  const nested = (inner: Record<string, unknown>) =>
    run({ nodes: [node('outer', { contains: ['inner'] }), node('inner', { trust: 'low', ...inner })], trustLevels: ['low'] });

  it('decision-missing on a nested zone', async () => {
    const { findings } = await nested({ decision: 'docs/gone.md' });
    expect(findings.map((f) => [f.ruleId, f.address])).toEqual([['decision-missing', 'main:inner']]);
    expect(findings[0].message).toContain("zone 'outer/inner'");
  });

  it('coderef-outside-root on a nested zone', async () => {
    const { findings } = await nested({ enforcedBy: [{ kind: 'k', decision: '../outside.md' }] });
    expect(findings.map((f) => [f.ruleId, f.address])).toEqual([['coderef-outside-root', 'main:inner']]);
  });

  it('enforcer-node-unresolved on a nested zone', async () => {
    const { findings } = await nested({ enforcedBy: [{ kind: 'k', node: 'main:ghost' }] });
    expect(findings.map((f) => [f.ruleId, f.address])).toEqual([['enforcer-node-unresolved', 'main:inner']]);
  });
});

describe('checkIntegrity: per-entry owners after { append }', () => {
  const ys = (d: Record<string, unknown>) => stringify(d);
  const mem = (name: string, files: Record<string, string>) => {
    const fs = new InMemoryFileSystem(name);
    fs.seed(files);
    return fs as FileSystem;
  };
  const baseMain = {
    apiVersion: 'v1',
    project: { name: 'Base' },
    codeRefs: ['src/base-root.ts'],
    nodes: [node('api', { codeRefs: ['src/base.ts'] }), node('z', { contains: ['api'], enforcedBy: [{ kind: 'fw', decision: 'docs/fw.md' }] })],
    entities: [{ name: 'Order', codeRefs: ['src/order.ts'] }],
  };

  /** The base's paths exist only in the base folder, so each must resolve from there. */
  async function run(selfMain: Record<string, unknown>, selfFiles: Record<string, string> = {}) {
    const base = mem('base', {
      'archcanvas/main.yaml': ys(baseMain),
      'src/base-root.ts': '',
      'src/base.ts': '',
      'src/order.ts': '',
      'docs/fw.md': '',
    });
    const self = mem('self', {
      'archcanvas/main.yaml': ys({ apiVersion: 'v1', extends: 'app', projects: { app: { path: 'base' } }, ...selfMain }),
      ...selfFiles,
    });
    const view = await loadResolvedProject(self, async () => base);
    expect(view.issues).toEqual([]);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    return checkIntegrity(view, index, tree);
  }
  const missing = (f: { ruleId: string; message: string }[]) =>
    f.filter((x) => x.ruleId === 'coderef-missing' || x.ruleId === 'decision-missing').map((x) => x.message);

  it('an appended node codeRef missing from the patch folder is reported; the base entry is not', async () => {
    const f = await run({ nodes: [{ id: 'api', codeRefs: { append: ['src/gone.ts'] } }] });
    expect(missing(f)).toEqual(["codeRef 'src/gone.ts' does not exist"]);
    expect(f.find((x) => x.ruleId === 'coderef-missing')).toMatchObject({ address: 'main:api', file: 'archcanvas/main.yaml' });
  });

  it('an appended entry present in the patch folder passes, next to a base entry present only in the base', async () => {
    const f = await run({ nodes: [{ id: 'api', codeRefs: { append: ['src/self.ts'] } }] }, { 'src/self.ts': '' });
    expect(missing(f)).toEqual([]);
  });

  it('a zone enforcedBy decision appended by the patch resolves from the patch folder', async () => {
    const f = await run({ nodes: [{ id: 'z', enforcedBy: { append: [{ kind: 'waf', decision: 'docs/waf.md' }] } }] });
    expect(missing(f)).toEqual(["Decision path (zone 'z') 'docs/waf.md' does not exist"]);
  });

  it('entity codeRefs have owners: appended ones resolve from the patch folder, base ones from the base', async () => {
    const f = await run({ entities: [{ name: 'Order', codeRefs: { append: ['src/gone-order.ts'] } }] });
    expect(missing(f)).toEqual(["codeRef on entity 'Order' 'src/gone-order.ts' does not exist"]);
  });

  it('an entity codeRef the patch writes is checked in the patch folder, not found in the base', async () => {
    const f = await run({ entities: [{ name: 'Order', codeRefs: ['src/order.ts'] }] });
    expect(missing(f)).toEqual(["codeRef on entity 'Order' 'src/order.ts' does not exist"]);
  });

  it('canvas-level codeRefs: only the entries the patch appended are reported', async () => {
    const f = await run({ codeRefs: { append: ['src/gone-root.ts'] } });
    expect(missing(f)).toEqual(["codeRef 'src/gone-root.ts' does not exist"]);
  });

  it('a three-project chain resolves every entry from its own project (fixture extends-append)', async () => {
    const dir = path.resolve(__dirname, '../../../fixtures/format-v1/extends-append');
    const view = await loadResolvedProject(new NodeFileSystem(path.join(dir, 'onprem')), fixtureOpener);
    expect(view.issues).toEqual([]);
    const index = buildProjectIndex(view.project);
    const { tree } = buildZoneTree(index, view.project.root.data);
    expect(missing(await checkIntegrity(view, index, tree))).toEqual([]);
  });
});
