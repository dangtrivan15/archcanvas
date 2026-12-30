import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import path from 'node:path';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { stringify } from 'yaml';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { ProjectLoadError } from '@/storage/fileResolver';
import { loadResolvedProject, type ProjectOpener } from '@/storage/extendsResolver';
import { buildProjectModel, validateProject, engineWarningId } from '@/core/overlay';
import { fixtureOpener } from '../../../helpers/fixturePins';
import { memorySource } from '@/platform/projectSource';
import { stackRegistry } from '../../../helpers/stackTypes';
import { createTestSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const FIXTURES = path.resolve(__dirname, '../../../fixtures/format-v1');
const { registry } = createRegistry(loadBuiltins(), new Map());

async function validateView(
  fs: FileSystem,
  open: ProjectOpener | null,
  nodeDefIssues?: { file: string; message: string }[],
  nodeDefWarnings?: { file: string; message: string }[],
  reg = registry,
) {
  const view = await loadResolvedProject(fs, open);
  const model = buildProjectModel(view, reg);
  const result = await validateProject(model, {
    registry: reg,
    links: { openProject: open, chain: view.chain, requireProjects: false },
    nodeDefIssues,
    nodeDefWarnings,
  });
  return { model, result, view };
}

const runDisk = (...parts: string[]) => validateView(new NodeFileSystem(path.join(FIXTURES, ...parts)), fixtureOpener);

/** Plain YAML: patch entries may omit `type`, so the Canvas-validating serializer can't write them. */
const y = (d: Record<string, unknown>) => stringify(d);

/** In-memory projects by name; `projects.<name>.path` is the key here, and each base needs its own. */
function mem(projects: Record<string, Record<string, unknown>>) {
  const byName = new Map<string, InMemoryFileSystem>();
  for (const [name, files] of Object.entries(projects)) {
    const fs = new InMemoryFileSystem(name);
    fs.seed(Object.fromEntries(Object.entries(files).map(([f, d]) => [`archcanvas/${f}`, y(d as Record<string, unknown>)])));
    byName.set(name, fs);
  }
  const open: ProjectOpener = async ({ entry }) => {
    const fs = byName.get((entry as { path: string }).path);
    if (!fs) throw new Error('no project found there');
    return fs;
  };
  return { fs: (name: string) => byName.get(name)! as FileSystem, open };
}

const ids = (r: { result: { findings: { ruleId: string }[] } }) => r.result.findings.map((f) => f.ruleId);

describe('extends/ fixtures (README outcomes)', () => {
  it('base: no zones, no trust findings, no errors', async () => {
    const r = await runDisk('extends', 'base');
    expect(r.model.trustFindings).toEqual([]);
    expect(r.model.tree.byPath.size).toBe(0);
    expect(r.result.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('local: no crossings', async () => {
    const r = await runDisk('extends', 'local');
    expect(r.model.crossings).toHaveLength(0);
    expect(r.result.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('cluster: two enforced crossings and no errors', async () => {
    const r = await runDisk('extends', 'cluster');
    const c = r.model.crossings;
    expect(c).toHaveLength(2);
    const api = c.find((x) => x.from === 'main:api')!;
    expect(api).toMatchObject({ to: 'main:agent-runtime', direction: 'down', enforced: true });
    expect(api.enforcedBy[0]).toMatchObject({ source: 'zone', zone: 'cluster/tenant', kind: 'network-policy' });
    const store = c.find((x) => x.from === 'main:agent-runtime')!;
    expect(store).toMatchObject({ to: 'main:object-store', direction: 'up', enforced: true });
    expect(store.enforcedBy[0]).toMatchObject({ source: 'edge', kind: 'presigned-url' });
    expect(ids(r)).not.toContain('trust-crossing-unenforced');
    expect(r.result.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('remote-worker: node-enforced up crossing, unenforced down crossing at info', async () => {
    const r = await runDisk('extends', 'remote-worker');
    const c = r.model.crossings;
    expect(c).toHaveLength(2);
    const waf = c.find((x) => x.to === 'main:edge-waf')!;
    expect(waf).toMatchObject({ from: 'main:agent-runtime', direction: 'up', enforced: true });
    expect(waf.enforcedBy[0]).toMatchObject({ source: 'node', kind: 'trust-enforcer' });
    const api = c.find((x) => x.from === 'main:api')!;
    expect(api).toMatchObject({ to: 'main:agent-runtime', direction: 'down', enforced: false });
    const hits = r.result.findings.filter((f) => f.ruleId === 'trust-crossing-unenforced');
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe('info');
    expect(r.result.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });
});

describe('extends-chain/ fixtures', () => {
  it('onprem validates over the whole chain without errors', async () => {
    const r = await runDisk('extends-chain', 'onprem');
    expect(r.view.chain.map((h) => h.name)).toEqual(['core', 'cloud', 'self']);
    expect(r.result.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('a missing base throws base-unreachable and a loop throws extends-cycle', async () => {
    const fs = (n: string) => new NodeFileSystem(path.join(FIXTURES, 'extends-chain', n));
    await expect(validateView(fs('dangling'), fixtureOpener)).rejects.toMatchObject({ reason: 'base-unreachable' });
    await expect(validateView(fs('cycle-a'), fixtureOpener)).rejects.toBeInstanceOf(ProjectLoadError);
    await expect(validateView(fs('cycle-a'), fixtureOpener)).rejects.toMatchObject({ reason: 'extends-cycle' });
  });
});

describe('installation-level findings on the resolved view', () => {
  const core = {
    'main.yaml': {
      apiVersion: 'v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'api', type: 'compute/service' },
        { id: 'db', type: 'data/database' },
      ],
      edges: [{ from: { node: 'api' }, to: { node: 'db' }, protocol: 'SQL' }],
    },
  };
  const cloud = {
    'main.yaml': {
      apiVersion: 'v1',
      extends: 'core',
      projects: { core: { path: 'core' } },
      trustLevels: ['low', 'high'],
      nodes: [
        { id: 'edge', type: 'zone/namespace', add: true, trust: 'low', contains: ['api'] },
        { id: 'vault', type: 'zone/namespace', add: true, trust: 'high', contains: ['db'] },
      ],
    },
  };
  const onprem = (extra: Record<string, unknown> = {}) => ({
    'main.yaml': { apiVersion: 'v1', extends: 'cloud', projects: { cloud: { path: 'cloud' } }, ...extra },
  });

  it('an inherited unenforced crossing is reported in the extending project', async () => {
    const p = mem({ core, cloud, onprem: onprem() });
    const r = await validateView(p.fs('onprem'), p.open);
    const hits = r.result.findings.filter((f) => f.ruleId === 'trust-crossing-unenforced');
    expect(hits).toHaveLength(1);
    expect(r.model.crossings).toHaveLength(1);
  });

  it('an enrichment that adds enforcedBy to the base edge clears it', async () => {
    const p = mem({
      core,
      cloud,
      onprem: onprem({ edges: [{ from: { node: 'api' }, to: { node: 'db' }, enforcedBy: [{ kind: 'mtls' }] }] }),
    });
    const r = await validateView(p.fs('onprem'), p.open);
    expect(ids(r)).not.toContain('trust-crossing-unenforced');
    expect(r.model.crossings[0].enforced).toBe(true);
  });
});

describe('content scoping', () => {
  const core = {
    'main.yaml': {
      apiVersion: 'v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'api', type: 'compute/service', args: { bogus: 'x' } },
        { id: 'orphan', type: 'compute/service' },
      ],
    },
  };
  const ext = (nodes: unknown[] = []) => ({
    'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes },
  });

  it('the base reports its own invalid-arg', async () => {
    const p = mem({ core });
    const r = await validateView(p.fs('core'), p.open);
    expect(ids(r)).toContain('invalid-arg');
  });

  it("a base invalid-arg isn't repeated in the extending project", async () => {
    const p = mem({ core, ext: ext() });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).not.toContain('invalid-arg');
  });

  it('an enrichment of the base node makes it the extending project to report', async () => {
    const p = mem({ core, ext: ext([{ id: 'api', args: { language: 'Go' } }]) });
    const r = await validateView(p.fs('ext'), p.open);
    expect(r.result.findings.filter((f) => f.ruleId === 'invalid-arg').map((f) => f.address)).toEqual(['main:api']);
  });

  it('design rules on base nodes are not repeated; self-added nodes are checked', async () => {
    const base = mem({ core });
    const baseRun = await validateView(base.fs('core'), base.open);
    const baseDesign = baseRun.result.findings.filter((f) => f.source === 'builtin-rule');
    expect(baseDesign.length).toBeGreaterThan(0);

    const p = mem({ core, ext: ext() });
    const r = await validateView(p.fs('ext'), p.open);
    expect(r.result.findings.filter((f) => f.source === 'builtin-rule')).toEqual([]);

    const q = mem({ core, ext: ext([{ id: 'lonely', type: 'compute/service' }]) });
    const r2 = await validateView(q.fs('ext'), q.open);
    expect(r2.result.findings.filter((f) => f.source === 'builtin-rule').every((f) => f.nodeId === 'lonely')).toBe(true);
  });
});

describe('replace-incompatible', () => {
  const core = {
    'main.yaml': {
      apiVersion: 'v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'api', type: 'compute/service' },
        { id: 'db', type: 'data/database' },
      ],
      edges: [
        { from: { node: 'api' }, to: { node: 'db' }, protocol: 'SQL' },
        { from: { node: 'api' }, to: { node: 'db' }, label: 'no protocol' },
      ],
    },
  };
  const ext = (nodes: unknown[]) => ({
    'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes },
  });

  it('errors when the new type has no port for a protocol the old type carried', async () => {
    const p = mem({ core, ext: ext([{ id: 'db', type: 'data/object-storage' }]) });
    const r = await validateView(p.fs('ext'), p.open);
    const hit = r.result.findings.find((f) => f.ruleId === 'replace-incompatible');
    expect(hit).toMatchObject({ severity: 'error', address: 'main:db', file: 'archcanvas/main.yaml' });
    expect(r.result.findings.filter((f) => f.ruleId === 'replace-incompatible')).toHaveLength(1);
  });

  it('passes when the new type carries the protocol too', async () => {
    const p = mem({ core, ext: ext([{ id: 'db', type: 'integration/etl-pipeline' }]) });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).not.toContain('replace-incompatible');
  });

  it('judges a stack replacement by the type its end reaches', async () => {
    const stack = (jobType: string) =>
      ext([{ id: 'db', type: 'test-stack/server', jobs: [{ name: 'main', type: jobType, args: { engine: 'PostgreSQL' } }] }]);
    const kept = mem({ core, ext: stack('data/database') });
    const ok = await validateView(kept.fs('ext'), kept.open, undefined, undefined, stackRegistry());
    expect(ids(ok)).not.toContain('replace-incompatible');
    const lost = mem({ core, ext: stack('security/auth-provider') });
    const bad = await validateView(lost.fs('ext'), lost.open, undefined, undefined, stackRegistry());
    expect(bad.result.findings.filter((f) => f.ruleId === 'replace-incompatible')).toHaveLength(1);
  });

  it('skips a replacement whose new type is not in the registry (unknown-node-type reports it)', async () => {
    const p = mem({ core, ext: ext([{ id: 'db', type: 'nope/unknown' }]) });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).not.toContain('replace-incompatible');
    expect(ids(r)).toContain('unknown-node-type');
  });

  it('an enrichment is not a replacement', async () => {
    const p = mem({ core, ext: ext([{ id: 'db', args: { engine: 'SQLite' } }]) });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).not.toContain('replace-incompatible');
  });
});

describe('load issues from a base', () => {
  it('name the base project in the message and keep the issue file', async () => {
    const p = mem({
      core: {
        'main.yaml': { apiVersion: 'v1', project: { name: 'Core' }, nodes: [{ id: 'sub', ref: 'missing.yaml' }] },
      },
      ext: { 'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } } } },
    });
    const r = await validateView(p.fs('ext'), p.open);
    const f = r.result.findings.find((x) => x.ruleId === 'ref-load-failed')!;
    expect(f.file).toBe('archcanvas/main.yaml');
    expect(f.message).toContain("'core'");
  });
});

describe('projects without extends', () => {
  const main = (extra: Record<string, unknown> = {}) => ({
    'main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes: [{ id: 'a', type: 'compute/service' }], ...extra },
  });

  it("a broken subsystem doesn't block the other canvases", async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes: [{ id: 'sub', ref: 'sub.yaml' }, { id: 'a', type: 'nope/unknown' }] }),
      'archcanvas/sub.yaml': 'nodes: [unclosed',
    });
    const { result } = await validateView(fs, null);
    expect(result.findings.some((f) => f.ruleId === 'ref-load-failed' || f.ruleId === 'file-unparseable')).toBe(true);
    expect(result.findings.some((f) => f.ruleId === 'unknown-node-type' && f.address === undefined)).toBe(true);
  });

  it('a broken nodedef -> file-invalid on archcanvas/nodedefs/<f>', async () => {
    const p = mem({ p: main() });
    const { result } = await validateView(p.fs('p'), null, [
      { file: 'bad.yaml', message: 'Schema validation failed: x' },
      { file: 'worse.yaml', message: 'Invalid YAML: y' },
    ]);
    expect(result.findings.find((f) => f.file === 'archcanvas/nodedefs/bad.yaml')).toMatchObject({
      ruleId: 'file-invalid',
      severity: 'error',
    });
    expect(result.findings.find((f) => f.file === 'archcanvas/nodedefs/worse.yaml')?.ruleId).toBe('file-unparseable');
  });

  it('an outdated nodedef copy from the loader -> nodedef-copy-outdated warning on its file', async () => {
    const { loadProjectLocal } = await import('@/core/registry/loader');
    const builtin = [...loadBuiltins().values()][0];
    const copy = stringify({
      kind: 'NodeDef', apiVersion: 'v1',
      metadata: { name: builtin.metadata.name, namespace: builtin.metadata.namespace, version: '0.0.1', displayName: 'Old', description: 'old', icon: 'Box', shape: 'rectangle' },
      spec: { ports: [{ name: 'in', direction: 'inbound', protocol: ['HTTP'] }] },
    });
    const fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/nodedefs/old.yaml': copy });
    const local = await loadProjectLocal(fs, null);
    const p = mem({ p: main() });
    const { result } = await validateView(p.fs('p'), null, undefined, local.warnings);
    expect(result.findings.find((f) => f.ruleId === 'nodedef-copy-outdated')).toMatchObject({
      severity: 'warning',
      file: 'archcanvas/nodedefs/old.yaml',
      message: local.warnings[0].message,
    });
  });

  it('engine warnings get kebab ids', async () => {
    const p = mem({ p: { 'main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes: [{ id: 'a', type: 'nope/unknown' }] } } });
    const { result } = await validateView(p.fs('p'), null);
    expect(result.findings.find((x) => x.ruleId === 'unknown-node-type')).toMatchObject({
      severity: 'warning',
      source: 'integrity',
      canvasId: 'main',
      file: 'archcanvas/main.yaml',
    });
    expect(engineWarningId('INVALID_PORT_DIRECTION')).toBe('invalid-port-direction');
    expect(engineWarningId('UNKNOWN_NODE_TYPE')).toBe('unknown-node-type');
  });

  it('findings are deduped and sorted by severity', async () => {
    const p = mem({ p: { 'main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes: [{ id: 'a', type: 'nope/unknown' }] } } });
    const { result } = await validateView(p.fs('p'), null, [
      { file: 'bad.yaml', message: 'Schema validation failed: x' },
      { file: 'bad.yaml', message: 'Schema validation failed: x' },
    ]);
    expect(result.findings.filter((f) => f.file === 'archcanvas/nodedefs/bad.yaml')).toHaveLength(1);
    const order = { error: 0, critical: 1, warning: 2, info: 3 } as const;
    const sevs = result.findings.map((f) => order[f.severity]);
    expect(sevs).toEqual([...sevs].sort((a, b) => a - b));
    expect(result.summary.total).toBe(result.findings.length);
  });

  it('conflict markers in two files give two findings', async () => {
    const marked = 'nodes:\n<<<<<<< HEAD\n  - id: x\n    type: compute/service\n=======\n  - id: y\n    type: compute/service\n>>>>>>> other\n';
    const fs = new InMemoryFileSystem();
    fs.seed({
      'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }] }),
      'archcanvas/a.yaml': marked,
      'archcanvas/b.yaml': marked,
    });
    const { result } = await validateView(fs, null);
    const hits = result.findings.filter((f) => f.ruleId === 'file-unparseable');
    expect(hits.map((f) => f.file).sort()).toEqual(['archcanvas/a.yaml', 'archcanvas/b.yaml']);
  });

  it('two edges between the same nodes on different ports give two trust findings', async () => {
    const p = mem({
      p: {
        'main.yaml': {
          apiVersion: 'archcanvas/v1',
          project: { name: 'P' },
          trustLevels: ['low', 'high'],
          nodes: [
            { id: 'lo', type: 'zone/namespace', trust: 'low', contains: ['web'] },
            { id: 'hi', type: 'zone/namespace', trust: 'high', contains: ['api'] },
            { id: 'web', type: 'compute/service', args: { language: 'Go' } },
            { id: 'api', type: 'compute/service', args: { language: 'Go' } },
          ],
          edges: [
            { from: { node: 'web', port: 'http-out' }, to: { node: 'api', port: 'http-in' } },
            { from: { node: 'web', port: 'grpc-out' }, to: { node: 'api', port: 'grpc-in' } },
          ],
        },
      },
    });
    const { result } = await validateView(p.fs('p'), null);
    const hits = result.findings.filter((f) => f.ruleId === 'trust-crossing-unenforced');
    expect(hits.map((f) => f.edgeKey).sort()).toEqual([
      'main:web#grpc-out→main:api#grpc-in',
      'main:web#http-out→main:api#http-in',
    ]);
    expect(new Set(hits.map((f) => f.message)).size).toBe(2);
  });

  it('a multi-line nodedef message keeps its first line and its classification', async () => {
    const p = mem({ p: main() });
    const { result } = await validateView(p.fs('p'), null, [
      { file: 'broken.yaml', message: 'Invalid YAML: Flow sequence must end with a ] at line 6, column 1:\n\n  bad: [\n\n^\n' },
      { file: 'invalid.yaml', message: 'Schema validation failed: metadata.name: required\nmore detail' },
    ]);
    const byFile = (f: string) => result.findings.find((x) => x.file === `archcanvas/nodedefs/${f}`);
    expect(byFile('broken.yaml')).toMatchObject({
      ruleId: 'file-unparseable',
      message: 'Invalid YAML: Flow sequence must end with a ] at line 6, column 1:',
    });
    expect(byFile('invalid.yaml')).toMatchObject({
      ruleId: 'file-invalid',
      message: 'Schema validation failed: metadata.name: required',
    });
  });
});

describe('linked/downstream', () => {
  it('the four link outcomes', async () => {
    const root = path.join(FIXTURES, 'linked/downstream');
    const { result } = await validateView(new NodeFileSystem(root), fixtureOpener);
    const status = Object.fromEntries(result.links.map((l) => [l.address, l.status]));
    expect(status).toMatchObject({
      'main:up-worker': 'ok',
      'main:up-missing': 'link-target-missing',
      'main:gone-node': 'link-project-unreachable',
      'main:ghost-node': 'link-project-undeclared',
    });
    const sev = (id: string) => result.findings.find((f) => f.address === `main:${id}` && f.ruleId.startsWith('link-'))?.severity;
    expect(sev('up-missing')).toBe('error');
    expect(sev('gone-node')).toBe('info');
    expect(sev('ghost-node')).toBe('error');
  });
});

describe('what the extending project wrote (fix round 1)', () => {
  const core = {
    'main.yaml': {
      apiVersion: 'v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'a', type: 'compute/service' },
        { id: 'b', type: 'compute/service' },
        { id: 'db', type: 'data/database' },
        { id: 'svc', ref: 'svc.yaml' },
      ],
      edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
    },
    'svc.yaml': { apiVersion: 'v1', id: 'svc', type: 'compute/service', nodes: [{ id: 'w', type: 'compute/worker' }] },
  };
  const ext = (extra: Record<string, unknown>) => ({
    'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, ...extra },
  });

  it('a zone gives no orphan-node; a plain node with no edges still does', async () => {
    const p = mem({
      p: {
        'main.yaml': {
          apiVersion: 'archcanvas/v1',
          project: { name: 'P' },
          nodes: [
            { id: 'z', type: 'zone/namespace', contains: ['a'] },
            { id: 'a', type: 'compute/service' },
            { id: 'plain', type: 'compute/service' },
          ],
        },
      },
    });
    const r = await validateView(p.fs('p'), null);
    expect(r.result.findings.filter((f) => f.ruleId === 'orphan-node').map((f) => f.nodeId).sort()).toEqual(['a', 'plain']);
  });

  it('findings in a subsystem patched through a differently named file point at the patch file', async () => {
    const p = mem({
      core,
      ext: {
        ...ext({ nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] }),
        'svc-patch.yaml': {
          apiVersion: 'v1',
          nodes: [
            { id: 'w', args: { bogus: 1 }, codeRefs: ['nope/w.ts'] },
            { id: 'lonely', type: 'compute/service', add: true },
          ],
        },
      },
    });
    const r = await validateView(p.fs('ext'), p.open);
    const mine = r.result.findings.filter((f) => f.address?.startsWith('svc:'));
    expect(mine.map((f) => f.ruleId)).toEqual(expect.arrayContaining(['invalid-arg', 'orphan-node', 'coderef-missing']));
    for (const f of mine) expect(f.file).toBe('archcanvas/svc-patch.yaml');
    expect(mine.find((f) => f.ruleId === 'invalid-arg' && f.address === 'svc:w')).toBeDefined();
  });

  it('a self-added edge with a bogus port reports unknown-port', async () => {
    const base = mem({ core });
    expect(ids(await validateView(base.fs('core'), base.open))).not.toContain('unknown-port');
    const p = mem({ core, ext: ext({ edges: [{ from: { node: 'a', port: 'bogus' }, to: { node: 'db' }, protocol: 'SQL', add: true }] }) });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).toContain('unknown-port');
  });

  it('a cycle self closes, or a node self adds inside a cycle, is reported; a base cycle is not repeated', async () => {
    const closes = mem({ core, ext: ext({ edges: [{ from: { node: 'b' }, to: { node: 'a' }, protocol: 'HTTP', add: true }] }) });
    expect(ids(await validateView(closes.fs('ext'), closes.open))).toContain('circular-dependency');

    const inside = mem({
      core,
      ext: ext({
        nodes: [{ id: 'x', type: 'compute/service', add: true }],
        edges: [
          { from: { node: 'a' }, to: { node: 'x' }, protocol: 'HTTP', add: true },
          { from: { node: 'x' }, to: { node: 'a' }, protocol: 'HTTP', add: true },
        ],
      }),
    });
    expect(ids(await validateView(inside.fs('ext'), inside.open))).toContain('circular-dependency');

    const cyc = {
      'main.yaml': {
        ...core['main.yaml'],
        edges: [
          { from: { node: 'a' }, to: { node: 'b' } },
          { from: { node: 'b' }, to: { node: 'a' } },
        ],
      },
      'svc.yaml': core['svc.yaml'],
    };
    const q = mem({ core: cyc, ext: ext({}) });
    expect(ids(await validateView(q.fs('core'), q.open))).toContain('circular-dependency');
    expect(ids(await validateView(q.fs('ext'), q.open))).not.toContain('circular-dependency');
  });
});

describe('each finding points at the file to fix', () => {
  const core = {
    'main.yaml': {
      apiVersion: 'v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'api', type: 'compute/service' },
        { id: 'svc', ref: 'svc.yaml' },
      ],
      edges: [{ from: { node: 'api' }, to: { node: '@svc/w' }, protocol: 'gRPC' }],
    },
    'svc.yaml': {
      apiVersion: 'v1',
      id: 'svc',
      type: 'compute/service',
      nodes: [
        { id: 'w', type: 'compute/worker' },
        { id: 'x', type: 'compute/worker' },
        { id: 'inner', type: 'zone/namespace', trust: 'internal', contains: ['x'] },
      ],
      edges: [{ from: { node: 'w' }, to: { node: 'x' }, protocol: 'gRPC' }],
    },
  };
  const extending = (base: string, extra: Record<string, unknown> = {}) => ({
    apiVersion: 'v1',
    extends: base,
    projects: { [base]: { path: base } },
    trustLevels: ['low', 'high'],
    ...extra,
  });
  const at = (r: { result: { findings: { ruleId: string; address?: string }[] } }, ruleId: string, address: string) =>
    r.result.findings.find((f) => f.ruleId === ruleId && f.address === address) as
      | { file?: string; project?: string }
      | undefined;

  it('a zone finding in a subsystem patched through a differently named file points at the patch', async () => {
    const p = mem({
      core,
      ext: {
        'main.yaml': extending('core', { nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] }),
        'svc-patch.yaml': {
          apiVersion: 'v1',
          nodes: [{ id: 'mine', type: 'zone/namespace', add: true, trust: 'bogus', contains: ['w', 'ghost'] }],
        },
      },
    });
    const r = await validateView(p.fs('ext'), p.open);
    for (const id of ['zone-member-unknown', 'trust-level-undeclared']) {
      const f = at(r, id, 'svc:mine');
      expect(f).toMatchObject({ file: 'archcanvas/svc-patch.yaml' });
      expect(f).not.toHaveProperty('project');
    }
    // An inherited zone on that canvas is fixed in the same patch file.
    expect(at(r, 'trust-level-undeclared', 'svc:inner')).toMatchObject({ file: 'archcanvas/svc-patch.yaml' });
  });

  it('a finding on a canvas this project has no file for carries the base file and project', async () => {
    const p = mem({ core, ext: { 'main.yaml': extending('core') } });
    const r = await validateView(p.fs('ext'), p.open);
    expect(at(r, 'trust-level-undeclared', 'svc:inner')).toMatchObject({ file: 'archcanvas/svc.yaml', project: 'core' });
  });

  it('through two bases, it is the nearest base that has a file for the canvas', async () => {
    const p = mem({
      core,
      cloud: {
        'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'svc', ref: 'svc-cloud.yaml' }] },
        'svc-cloud.yaml': { apiVersion: 'v1', nodes: [{ id: 'w', displayName: 'Worker' }] },
      },
      home: { 'main.yaml': extending('cloud') },
    });
    const r = await validateView(p.fs('home'), p.open);
    expect(at(r, 'trust-level-undeclared', 'svc:inner')).toMatchObject({ file: 'archcanvas/svc-cloud.yaml', project: 'cloud' });
  });

  it('a base load or patch issue keeps the base file and carries project', async () => {
    const p = mem({
      core: { 'main.yaml': { ...core['main.yaml'], nodes: [...core['main.yaml'].nodes, { id: 'gone', ref: 'gone.yaml' }] }, 'svc.yaml': core['svc.yaml'] },
      cloud: {
        'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'ghost', displayName: 'G' }] },
      },
      home: { 'main.yaml': extending('cloud') },
    });
    const r = await validateView(p.fs('home'), p.open);
    const load = r.result.findings.find((f) => f.ruleId === 'ref-load-failed');
    expect(load).toMatchObject({ file: 'archcanvas/main.yaml', project: 'core' });
    const patch = r.result.findings.find((f) => f.ruleId === 'patch-target-missing');
    expect(patch).toMatchObject({ file: 'archcanvas/main.yaml', project: 'cloud' });
  });

  it("this project's own findings carry no project", async () => {
    const p = mem({ core, ext: { 'main.yaml': extending('core', { nodes: [{ id: 'lonely', type: 'compute/service', add: true }, { id: 'ghost' }] }) } });
    const r = await validateView(p.fs('ext'), p.open);
    const own = r.result.findings.filter((f) => f.file === 'archcanvas/main.yaml');
    expect(own.map((f) => f.ruleId)).toEqual(expect.arrayContaining(['patch-target-missing', 'orphan-node']));
    for (const f of own) expect(f).not.toHaveProperty('project');
    const plain = await validateView(p.fs('core'), null);
    for (const f of plain.result.findings) expect(f).not.toHaveProperty('project');
  });
});

describe('zone-field-ignored', () => {
  const proj = (nodes: Record<string, unknown>[]) => ({ apiVersion: 'v1', project: { name: 'P' }, trustLevels: ['low', 'high'], nodes });
  const run = async (nodes: Record<string, unknown>[]) => {
    const p = mem({ p: { 'main.yaml': proj(nodes) } });
    return (await validateView(p.fs('p'), null)).result.findings.filter((f) => f.ruleId === 'zone-field-ignored');
  };

  it('a plain node with zone fields is reported once, naming the fields', async () => {
    const found = await run([{ id: 'api', type: 'compute/service', acceptsFrom: ['z'], enforcedBy: [{ kind: 'waf' }], decision: 'd.md' }]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', address: 'main:api', file: 'archcanvas/main.yaml' });
    expect(found[0].message).toContain('main:api');
    expect(found[0].message).toContain('acceptsFrom, enforcedBy, decision');
    expect(found[0].message).toContain('Add trust or contains');
  });

  it('a node with trust or contains is a zone and is not reported', async () => {
    const found = await run([
      { id: 'a', type: 'compute/service' },
      { id: 'z', type: 'zone/namespace', trust: 'low', acceptsFrom: ['y'] },
      { id: 'y', type: 'zone/namespace', contains: ['a'], decision: 'd.md' },
    ]);
    expect(found).toEqual([]);
  });

  it('is installation-level: a base node is reported in an extending project', async () => {
    const p = mem({
      core: { 'main.yaml': proj([{ id: 'api', type: 'compute/service', acceptsFrom: ['z'] }]) },
      ext: { 'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } } } },
    });
    const r = await validateView(p.fs('ext'), p.open);
    expect(r.result.findings.filter((f) => f.ruleId === 'zone-field-ignored')).toHaveLength(1);
  });
});

describe('file-unreferenced', () => {
  const main = { apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes: [{ id: 'svc', ref: 'svc.yaml' }] };
  const svc = { apiVersion: 'v1', id: 'svc', type: 'compute/service' };
  const stray = { apiVersion: 'v1', id: 'stray', type: 'compute/service' };
  const unref = (r: { result: { findings: { ruleId: string; file?: string; message: string }[] } }) =>
    r.result.findings.filter((f) => f.ruleId === 'file-unreferenced');

  it('reports a stray canvas, and not reached or app-managed files', async () => {
    const p = mem({
      p: { 'main.yaml': main, 'svc.yaml': svc, 'stray.yaml': stray, 'registry.lock.yaml': {}, 'settings.yaml': {}, 'nodedefs/a.yaml': {}, 'layout/l.yaml': {} },
    });
    const found = unref(await validateView(p.fs('p'), null));
    expect(found.map((f) => f.file)).toEqual(['archcanvas/stray.yaml']);
    expect(found[0].message).not.toContain('overlay');
  });

  it('never reports files under archcanvas/vendor/ as unreferenced', async () => {
    const fs = new InMemoryFileSystem('p');
    fs.seed({
      'archcanvas/main.yaml': y(main),
      'archcanvas/svc.yaml': y(svc),
      'archcanvas/vendor/github.com/acme/base/0123456789abcdef0123456789abcdef01234567/archcanvas/a.yaml': y(stray),
    });
    expect(unref(await validateView(fs, null))).toEqual([]);
  });

  it('a project with an old settings.yaml opens with no unreferenced-file finding', async () => {
    const settings = 'ai:\n  selectedProviderId: anthropic\n';
    const fs = new InMemoryFileSystem('p');
    fs.seed({
      'archcanvas/main.yaml': y(main),
      'archcanvas/svc.yaml': y(svc),
      'archcanvas/settings.yaml': settings,
    });

    await session.file.getState().openProject(memorySource(fs));

    expect(session.file.getState().status).toBe('loaded');
    expect(await fs.readFile('archcanvas/settings.yaml')).toBe(settings);
    expect(unref(await validateView(fs, null))).toEqual([]);
  });

  it('says deployments/ and kind: Deployment files are leftover overlays', async () => {
    const p = mem({
      p: {
        'main.yaml': main,
        'svc.yaml': svc,
        'deployments/old.yaml': { apiVersion: 'v1', id: 'old' },
        'dep.yaml': { kind: 'Deployment', apiVersion: 'v1' },
      },
    });
    const found = unref(await validateView(p.fs('p'), null));
    expect(found.map((f) => f.file).sort()).toEqual(['archcanvas/dep.yaml', 'archcanvas/deployments/old.yaml']);
    for (const f of found) {
      expect(f.message).toContain('overlay');
      expect(f.message).toContain('extends');
      expect(f.message).toContain('patches');
    }
  });

  it('an extending project: patch files and added subsystems are reached, a stray is not', async () => {
    const core = { 'main.yaml': main, 'svc.yaml': svc, 'core-stray.yaml': stray };
    const p = mem({
      core,
      ext: {
        'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'svc', ref: 'svc.yaml' }, { id: 'extra', ref: 'extra.yaml', add: true }] },
        'svc.yaml': { apiVersion: 'v1', id: 'svc', description: 'patched' },
        'extra.yaml': { apiVersion: 'v1', id: 'extra', type: 'compute/service' },
        'old.yaml': stray,
      },
    });
    const found = unref(await validateView(p.fs('ext'), p.open));
    expect(found.map((f) => f.file)).toEqual(['archcanvas/old.yaml']);
    for (const f of found) expect(f).not.toHaveProperty('project');
  });

  it('a deployments folder at any depth holds leftover overlays', async () => {
    const p = mem({ p: { 'main.yaml': main, 'svc.yaml': svc, 'old/deployments/x.yaml': { apiVersion: 'v1', id: 'x' } } });
    const found = unref(await validateView(p.fs('p'), null));
    expect(found.map((f) => f.file)).toEqual(['archcanvas/old/deployments/x.yaml']);
    expect(found[0].message).toContain('overlay');
  });

  it('a patch file ignored for patch-ref-conflict is named by a ref, so it is not unreferenced', async () => {
    const p = mem({
      core: {
        'main.yaml': { apiVersion: 'v1', project: { name: 'P' }, nodes: [{ id: 'a', ref: 'shared.yaml' }, { id: 'b', ref: 'shared.yaml' }] },
        'shared.yaml': svc,
      },
      ext: {
        'main.yaml': {
          apiVersion: 'v1',
          extends: 'core',
          projects: { core: { path: 'core' } },
          nodes: [{ id: 'a', ref: 'p1.yaml' }, { id: 'b', ref: 'p2.yaml' }],
        },
        'p1.yaml': { apiVersion: 'v1', description: 'one' },
        'p2.yaml': { apiVersion: 'v1', description: 'two' },
      },
    });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).toContain('patch-ref-conflict');
    expect(unref(r)).toEqual([]);
  });

  it('a patch for a base subsystem that failed to load is named by a ref, so it is not unreferenced', async () => {
    const p = mem({
      core: { 'main.yaml': main },
      ext: {
        'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] },
        'svc-patch.yaml': { apiVersion: 'v1', description: 'patched' },
      },
    });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).toContain('ref-load-failed');
    expect(unref(r)).toEqual([]);
  });

  it('refs are followed through files that never loaded: a patch below a failed base subsystem', async () => {
    const p = mem({
      core: { 'main.yaml': main },
      ext: {
        'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] },
        'svc-patch.yaml': { apiVersion: 'v1', nodes: [{ id: 'inner', ref: 'inner-patch.yaml' }] },
        'inner-patch.yaml': { apiVersion: 'v1', description: 'patched' },
        'stray.yaml': stray,
      },
    });
    const found = unref(await validateView(p.fs('ext'), p.open));
    expect(found.map((f) => f.file)).toEqual(['archcanvas/stray.yaml']);
  });

  it('refs are followed through an invalid subsystem of a project without extends', async () => {
    const p = mem({
      p: {
        'main.yaml': { apiVersion: 'v1', project: { name: 'P' }, nodes: [{ id: 'a', ref: 'a.yaml' }] },
        'a.yaml': { apiVersion: 'v1', id: 'a', type: 'Not A Type', nodes: [{ id: 'b', ref: 'b.yaml' }] },
        'b.yaml': svc,
      },
    });
    const r = await validateView(p.fs('p'), null);
    expect(ids(r)).toContain('file-invalid');
    expect(unref(r)).toEqual([]);
  });

  it('refs are followed through an invalid added subsystem of an extending project', async () => {
    const p = mem({
      core: { 'main.yaml': main, 'svc.yaml': svc },
      ext: {
        'main.yaml': { apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'extra', ref: 'extra.yaml', add: true }] },
        'extra.yaml': { apiVersion: 'v1', id: 'extra', type: 'Not A Type', nodes: [{ id: 'deep', ref: 'deep.yaml' }] },
        'deep.yaml': svc,
      },
    });
    const r = await validateView(p.fs('ext'), p.open);
    expect(ids(r)).toContain('file-invalid');
    expect(unref(r)).toEqual([]);
  });

  it('a folder that cannot be listed skips the rule instead of failing validation', async () => {
    const p = mem({ p: { 'main.yaml': main, 'svc.yaml': svc, 'stray.yaml': stray } });
    const fs = p.fs('p');
    fs.listFilesRecursive = async () => {
      throw new Error('EACCES');
    };
    const r = await validateView(fs, null);
    expect(unref(r)).toEqual([]);
  });
});

describe('yaml-comment', () => {
  const comments = (r: { result: { findings: { ruleId: string; severity: string; file?: string; message: string }[] } }) =>
    r.result.findings.filter((f) => f.ruleId === 'yaml-comment');

  it("reports each of the project's own files that has comments, once, with their lines", async () => {
    const fs = new InMemoryFileSystem('p');
    fs.seed({
      'archcanvas/main.yaml': '# header\napiVersion: v1\nproject: { name: P }\nnodes:\n  - id: svc # the API\n    ref: svc.yaml\n',
      'archcanvas/svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\n',
    });
    const found = comments(await validateView(fs, null));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'info', file: 'archcanvas/main.yaml' });
    expect(found[0].message).toContain('lines 1, 5');
    expect(found[0].message).toContain('archcanvas fmt');
    expect(found[0].message).toContain('description');
  });

  it("an extending project: its own patch file is reported, the base's files are not", async () => {
    const base = new InMemoryFileSystem('base');
    base.seed({
      'archcanvas/main.yaml': '# the base\napiVersion: v1\nproject: { name: B }\nnodes:\n  - id: svc\n    ref: svc.yaml\n  - id: db\n    ref: db.yaml\n',
      'archcanvas/svc.yaml': '# base subsystem\napiVersion: v1\nid: svc\ntype: compute/service\n',
      'archcanvas/db.yaml': '# only the base has this file\napiVersion: v1\nid: db\ntype: data/database\n',
    });
    const local = new InMemoryFileSystem('local');
    local.seed({
      'archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'base', projects: { base: { path: 'base' } }, nodes: [{ id: 'svc', ref: 'svc.yaml' }] }),
      'archcanvas/svc.yaml': 'apiVersion: v1\n# why this patch\ndescription: changed here\n',
    });
    const open: ProjectOpener = async () => base;
    const found = comments(await validateView(local, open));
    expect(found.map((f) => [f.file, f.message.includes('line 2')])).toEqual([['archcanvas/svc.yaml', true]]);
    expect(found[0].message).toContain("a description this file already sets (a new one in a patch file replaces the base's text");
  });
});

describe('symlink-ignored', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('names each link any check met, after every check has read what it needs', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'archcanvas-links-')));
    dirs.push(root);
    mkdirSync(path.join(root, 'archcanvas'));
    mkdirSync(path.join(root, 'src'));
    writeFileSync(
      path.join(root, 'archcanvas', 'main.yaml'),
      y({
        apiVersion: 'v1',
        project: { name: 'P' },
        nodes: [
          { id: 'api', type: 'compute/service', codeRefs: ['src/linked.ts', 'src/real.ts'] },
          { id: 'orders', ref: 'orders.yaml' },
        ],
      }),
    );
    writeFileSync(path.join(root, 'src', 'real.ts'), 'export {};\n');
    writeFileSync(path.join(root, 'shared.yaml'), y({ apiVersion: 'v1', id: 'orders', type: 'compute/service' }));
    symlinkSync('real.ts', path.join(root, 'src', 'linked.ts'));
    symlinkSync('../shared.yaml', path.join(root, 'archcanvas', 'orders.yaml'));
    symlinkSync('../shared.yaml', path.join(root, 'archcanvas', 'stray.yaml'));

    const fs = new NodeFileSystem(root);
    const view = await loadResolvedProject(fs, null);
    const model = buildProjectModel(view, registry);
    const { findings, summary } = await validateProject(model, {
      registry,
      links: { openProject: null, chain: view.chain, requireProjects: false },
      skippedLinks: () => fs.skippedLinks(),
    });

    const links = findings.filter((f) => f.ruleId === 'symlink-ignored');
    expect(links.map((f) => [f.file, f.severity])).toEqual([
      ['archcanvas/orders.yaml', 'warning'],
      ['archcanvas/stray.yaml', 'warning'],
      ['src/linked.ts', 'warning'],
    ]);
    expect(links[0].message).toBe(
      "'archcanvas/orders.yaml' is a symbolic link. ArchCanvas does not follow links, so it counts as missing, as it does in the app",
    );
    expect(links[0].suggestion).toBe(
      "Replace the link with the real file or folder, or refer to the real path. To reuse another project's design, pin that project (guide section 7)",
    );
    expect(findings).toContainEqual(
      expect.objectContaining({
        ruleId: 'ref-load-failed',
        message: "Failed to load ref 'orders.yaml': archcanvas/orders.yaml is a symbolic link, which ArchCanvas does not follow",
      }),
    );
    expect(findings.filter((f) => f.ruleId === 'coderef-missing').map((f) => f.message)).toEqual([
      "codeRef 'src/linked.ts' does not exist",
    ]);
    expect(findings.some((f) => f.ruleId === 'file-unreferenced')).toBe(false);
    expect(summary.warning).toBe(findings.filter((f) => f.severity === 'warning').length);
  });

  it('includes a link only the project-link check met, which runs last', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'archcanvas-links-')));
    dirs.push(root);
    mkdirSync(path.join(root, 'archcanvas', 'vendor'), { recursive: true });
    mkdirSync(path.join(root, 'elsewhere', 'archcanvas'), { recursive: true });
    writeFileSync(
      path.join(root, 'archcanvas', 'main.yaml'),
      y({
        apiVersion: 'v1',
        project: { name: 'P' },
        projects: { core: { git: 'https://github.com/acme/core', rev: 'a'.repeat(40) } },
        nodes: [{ id: 'w', type: 'compute/worker', link: { project: 'core', node: 'worker' } }],
      }),
    );
    writeFileSync(path.join(root, 'elsewhere', 'archcanvas', 'main.yaml'), y({ nodes: [{ id: 'worker', type: 'compute/worker' }] }));
    symlinkSync('../../elsewhere', path.join(root, 'archcanvas', 'vendor', 'core'));

    const fs = new NodeFileSystem(root);
    // Reads the linked project through the opened project's folder, as the pin opener does.
    const open: ProjectOpener = async () => {
      await fs.readFile('archcanvas/vendor/core/archcanvas/main.yaml');
      return fs;
    };
    const view = await loadResolvedProject(fs, null);
    const model = buildProjectModel(view, registry);
    const { findings } = await validateProject(model, {
      registry,
      links: { openProject: open, chain: view.chain, requireProjects: false },
      skippedLinks: () => fs.skippedLinks(),
    });
    expect(findings.filter((f) => f.ruleId === 'symlink-ignored').map((f) => f.file)).toEqual(['archcanvas/vendor/core']);
  });

  it('reports nothing when no reader is given, as in the app', async () => {
    const fs = new InMemoryFileSystem('p');
    fs.seed({ 'archcanvas/main.yaml': y({ apiVersion: 'v1', project: { name: 'P' }, nodes: [] }) });
    const r = await validateView(fs, null);
    expect(ids(r)).not.toContain('symlink-ignored');
  });
});

describe('job findings', () => {
  const job = (type: string, name: string, extra: Record<string, unknown> = {}) => ({ type, name, ...extra });
  const single = (nodes: unknown[], edges: unknown[] = []) =>
    mem({ p: { 'main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'P' }, nodes, edges } } });
  const find = async (nodes: unknown[], ruleId: string, edges: unknown[] = []) => {
    const p = single(nodes, edges);
    const r = await validateView(p.fs('p'), null, undefined, undefined, stackRegistry());
    return r.result.findings.filter((f) => f.ruleId === ruleId);
  };
  const svc = { id: 'svc', type: 'compute/service' };
  const two = {
    id: 'pg',
    type: 'test-stack/server',
    jobs: [job('data/database', 'orders-db', { args: { engine: 'PostgreSQL' } }), job('ai/vector-store', 'embeddings', { args: { engine: 'pgvector' } })],
  };

  it('unknown-job-type', async () => {
    const f = await find([{ id: 'pg', type: 'test-stack/server', jobs: [job('nope/missing', 'x')] }], 'unknown-job-type');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'warning', message: "Node 'pg' has a job 'x' of type 'nope/missing', which is not in the registry" });
  });

  it('job-type-not-allowed, not implemented and stack type', async () => {
    const a = await find([{ id: 'pg', type: 'test-stack/server', jobs: [job('compute/service', 'api')] }], 'job-type-not-allowed');
    expect(a[0]).toMatchObject({ severity: 'warning', message: "Node 'pg' has a job 'api' of type 'compute/service', which its type does not implement" });
    const b = await find([{ id: 'r', type: 'test-stack/replica', jobs: [job('test-stack/server', 'srv')] }], 'job-type-not-allowed');
    expect(b[0]).toMatchObject({
      severity: 'warning',
      message: "Node 'r' has a job 'srv' of type 'test-stack/server', which is a stack type; a job must be a type with no implements",
    });
  });

  it('edge-job-missing', async () => {
    const f = await find([svc, two], 'edge-job-missing', [{ from: { node: 'svc' }, to: { node: 'pg' } }]);
    expect(f[0]).toMatchObject({ severity: 'warning', message: "Edge 'svc' -> 'pg' names no job, but node 'pg' does several jobs" });
  });

  it('edge-job-unknown', async () => {
    const f = await find([svc, two], 'edge-job-unknown', [{ from: { node: 'svc' }, to: { node: 'pg', job: 'ghost' } }]);
    expect(f[0]).toMatchObject({ severity: 'warning', message: "Edge 'svc' -> 'pg' names job 'ghost', which node 'pg' does not have" });
  });

  it('invalid-arg and unknown-port name the job', async () => {
    const bad = { id: 'pg', type: 'test-stack/server', jobs: [job('data/database', 'orders-db', { args: { engine: 'PostgreSQL', colour: 'red' } })] };
    const a = await find([bad], 'invalid-arg');
    expect(a[0].message).toBe("Node 'pg' job 'orders-db' has an invalid argument 'colour': unknown argument");
    const b = await find([svc, two], 'unknown-port', [{ from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings', port: 'replication-out' } }]);
    expect(b[0].message).toBe("Node 'pg' job 'embeddings' uses a port 'replication-out' that its job type does not declare");
  });

  it('invalid-port-direction names the job', async () => {
    const f = await find([svc, two], 'invalid-port-direction', [{ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db', port: 'replication-out' } }]);
    expect(f).toHaveLength(1);
    expect(f[0].message).toBe("Port 'replication-out' on node 'pg' job 'orders-db' is used in the wrong direction (expected inbound)");
  });

  it('an extending project keeps an edge-job warning only for an arrow it patched', async () => {
    const baseEdge = { from: { node: 'svc' }, to: { node: 'pg' } };
    const core = { 'main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [svc, two], edges: [baseEdge] } };
    const ext = (edges?: unknown[]) => ({
      'main.yaml': { apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } }, ...(edges ? { edges } : {}) },
    });
    const patched = mem({ core, ext: ext([{ ...baseEdge, enforcedBy: [{ kind: 'mtls' }] }]) });
    const r = await validateView(patched.fs('ext'), patched.open, undefined, undefined, stackRegistry());
    expect(ids(r)).toContain('edge-job-missing');
    const untouched = mem({ core, ext: ext() });
    const q = await validateView(untouched.fs('ext'), untouched.open, undefined, undefined, stackRegistry());
    expect(ids(q)).not.toContain('edge-job-missing');
  });
});
