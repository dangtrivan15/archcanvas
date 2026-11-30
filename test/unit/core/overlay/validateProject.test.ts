import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { serializeCanvas } from '@/storage/yamlCodec';
import { loadProjectModel, validateProject, engineWarningId } from '@/core/overlay';
import type { LinkCheckOptions } from '@/core/overlay';

const FIXTURES = path.resolve(__dirname, '../../../fixtures/format-v1');
const { registry } = createRegistry(loadBuiltins(), new Map());

function linkOpts(root: string, over: Partial<Omit<LinkCheckOptions, 'chain'>> = {}): Omit<LinkCheckOptions, 'chain'> {
  return {
    openProject: async ({ declaredPath, override }) => {
      const dir = path.resolve(root, override ?? declaredPath);
      const { existsSync } = await import('node:fs');
      return existsSync(path.join(dir, '.archcanvas')) ? new NodeFileSystem(dir) : null;
    },
    overrides: new Map(),
    requireProjects: false,
    ...over,
  };
}

async function runFixture(name: string, over: Partial<Omit<LinkCheckOptions, 'chain'>> = {}) {
  const root = path.join(FIXTURES, name);
  const fs = new NodeFileSystem(root);
  const model = await loadProjectModel(fs, registry);
  const result = await validateProject(model, { registry, fs, links: linkOpts(root, over) });
  return { model, result };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

async function runMem(files: Record<string, string>, nodeDefIssues?: { file: string; message: string }[]) {
  const fs = new InMemoryFileSystem();
  fs.seed(files);
  const model = await loadProjectModel(fs as FileSystem, registry);
  const result = await validateProject(model, {
    registry,
    fs,
    links: { openProject: null, overrides: new Map(), requireProjects: false },
    nodeDefIssues,
  });
  return { model, result };
}

describe('worked example', () => {
  it('has no error-severity findings', async () => {
    const { result } = await runFixture('worked-example');
    expect(result.findings.filter((f) => f.severity === 'error')).toEqual([]);
    expect(result.summary.error).toBe(0);
  });

  it('deployment analyses', async () => {
    const { model } = await runFixture('worked-example');
    expect(model.deployments.map((d) => d.loaded.name)).toEqual(['cluster', 'local', 'remote-worker']);
    const by = Object.fromEntries(model.deployments.map((d) => [d.loaded.name, d]));
    expect(by['cluster'].crossings).toHaveLength(2);
    expect(by['cluster'].crossings.every((c) => c.enforced)).toBe(true);
    expect(by['local'].crossings).toHaveLength(0);
    expect(by['remote-worker'].crossings).toHaveLength(2);
    expect(by['remote-worker'].crossings.every((c) => !c.enforced)).toBe(true);
  });

  it('trust-crossing-unenforced is critical for agent-runtime -> object-store and info for api -> agent-runtime', async () => {
    const { result } = await runFixture('worked-example');
    const hits = result.findings.filter((f) => f.ruleId === 'trust-crossing-unenforced' && f.deployment === 'remote-worker');
    expect(hits.find((f) => f.severity === 'critical')?.message).toMatch(/agent-runtime/);
    expect(hits.find((f) => f.severity === 'critical')?.message).toMatch(/object-store/);
    expect(hits.find((f) => f.severity === 'info')?.message).toMatch(/api/);
    expect(hits).toHaveLength(2);
    expect(result.findings.filter((f) => f.ruleId === 'trust-crossing-unenforced' && f.deployment !== 'remote-worker')).toEqual([]);
  });

  it('finding list matches the snapshot', async () => {
    const { result } = await runFixture('worked-example');
    expect(
      result.findings.map((f) => ({ ruleId: f.ruleId, severity: f.severity, address: f.address, deployment: f.deployment })),
    ).toMatchSnapshot();
  });
});

describe('linked/downstream', () => {
  it('the four link outcomes', async () => {
    const { result } = await runFixture('linked/downstream');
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
    expect(result.findings.find((f) => f.address === 'main:up-worker' && f.ruleId.startsWith('link-'))).toBeUndefined();
  });

  it('requireProjects escalates gone-node', async () => {
    const { result } = await runFixture('linked/downstream', { requireProjects: true });
    const f = result.findings.find((x) => x.address === 'main:gone-node' && x.ruleId === 'link-project-unreachable');
    expect(f?.severity).toBe('error');
  });
});

describe('in-memory projects', () => {
  const main = (extra: Record<string, unknown> = {}) =>
    y({ project: { name: 'P' }, nodes: [{ id: 'sub', ref: 'sub.yaml' }, { id: 'a', type: 'compute/service' }], ...extra });

  it("a broken subsystem doesn't block the other canvases", async () => {
    const { result } = await runMem({
      '.archcanvas/main.yaml': y({
        project: { name: 'P' },
        nodes: [{ id: 'sub', ref: 'sub.yaml' }, { id: 'a', type: 'nope/unknown' }],
      }),
      '.archcanvas/sub.yaml': 'nodes: [unclosed',
    });
    expect(result.findings.some((f) => f.ruleId === 'ref-load-failed' || f.ruleId === 'file-unparseable')).toBe(true);
    expect(result.findings.some((f) => f.ruleId === 'unknown-node-type' && f.address === undefined)).toBe(true);
  });

  it('a version-unsupported deployment is skipped and reported with deployment set', async () => {
    const { model, result } = await runMem({
      '.archcanvas/main.yaml': main(),
      '.archcanvas/sub.yaml': y({ nodes: [] }),
      '.archcanvas/deployments/future.yaml': 'kind: Deployment\napiVersion: v99\nzones: []\n',
    });
    expect(model.deployments).toHaveLength(0);
    const f = result.findings.find((x) => x.ruleId === 'version-unsupported');
    expect(f?.deployment).toBe('future');
    expect(f?.severity).toBe('error');
    expect(f?.file).toBe('.archcanvas/deployments/future.yaml');
  });

  it('a broken nodedef -> file-invalid on .archcanvas/nodedefs/<f>', async () => {
    const { result } = await runMem(
      { '.archcanvas/main.yaml': y({ project: { name: 'P' } }) },
      [
        { file: 'bad.yaml', message: 'Schema validation failed: x' },
        { file: 'worse.yaml', message: 'Invalid YAML: y' },
      ],
    );
    const bad = result.findings.find((f) => f.file === '.archcanvas/nodedefs/bad.yaml');
    expect(bad).toMatchObject({ ruleId: 'file-invalid', severity: 'error' });
    expect(result.findings.find((f) => f.file === '.archcanvas/nodedefs/worse.yaml')?.ruleId).toBe('file-unparseable');
  });

  it('engine warnings get kebab ids', async () => {
    const { result } = await runMem({
      '.archcanvas/main.yaml': y({ project: { name: 'P' }, nodes: [{ id: 'a', type: 'nope/unknown' }] }),
    });
    const f = result.findings.find((x) => x.ruleId === 'unknown-node-type');
    expect(f).toMatchObject({ severity: 'warning', source: 'integrity', canvasId: 'main', file: '.archcanvas/main.yaml' });
    expect(engineWarningId('INVALID_PORT_DIRECTION')).toBe('invalid-port-direction');
    expect(engineWarningId('UNKNOWN_NODE_TYPE')).toBe('unknown-node-type');
  });

  it('findings are deduped and sorted by severity', async () => {
    const { result } = await runMem(
      {
        '.archcanvas/main.yaml': y({ project: { name: 'P' }, nodes: [{ id: 'a', type: 'nope/unknown' }] }),
      },
      [
        { file: 'bad.yaml', message: 'Schema validation failed: x' },
        { file: 'bad.yaml', message: 'Schema validation failed: x' },
      ],
    );
    expect(result.findings.filter((f) => f.file === '.archcanvas/nodedefs/bad.yaml')).toHaveLength(1);
    const order = { error: 0, critical: 1, warning: 2, info: 3 } as const;
    const sevs = result.findings.map((f) => order[f.severity]);
    expect(sevs).toEqual([...sevs].sort((a, b) => a - b));
    expect(result.summary.total).toBe(result.findings.length);
  });

  it('conflict markers in two files give two findings', async () => {
    const marked = 'nodes:\n<<<<<<< HEAD\n  - id: x\n    type: compute/service\n=======\n  - id: y\n    type: compute/service\n>>>>>>> other\n';
    const { result } = await runMem({
      '.archcanvas/main.yaml': y({ project: { name: 'P' }, nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }] }),
      '.archcanvas/a.yaml': marked,
      '.archcanvas/b.yaml': marked,
    });
    const hits = result.findings.filter((f) => f.ruleId === 'file-unparseable');
    expect(hits.map((f) => f.file).sort()).toEqual(['.archcanvas/a.yaml', '.archcanvas/b.yaml']);
  });

  it('two edges between the same nodes on different ports give two trust findings', async () => {
    const { result } = await runMem({
      '.archcanvas/main.yaml': y({
        project: { name: 'P' },
        nodes: [
          { id: 'web', type: 'compute/service', args: { language: 'Go' } },
          { id: 'api', type: 'compute/service', args: { language: 'Go' } },
        ],
        edges: [
          { from: { node: 'web', port: 'http-out' }, to: { node: 'api', port: 'http-in' } },
          { from: { node: 'web', port: 'grpc-out' }, to: { node: 'api', port: 'grpc-in' } },
        ],
      }),
      '.archcanvas/deployments/d.yaml': [
        'kind: Deployment',
        'apiVersion: v1',
        'trustLevels: [low, high]',
        'zones:',
        '  - { id: low, trust: low, place: [main:web] }',
        '  - { id: high, trust: high, place: [main:api] }',
      ].join('\n'),
    });
    const hits = result.findings.filter((f) => f.ruleId === 'trust-crossing-unenforced');
    expect(hits.map((f) => f.edgeKey).sort()).toEqual([
      'main:web#grpc-out→main:api#grpc-in',
      'main:web#http-out→main:api#http-in',
    ]);
    expect(new Set(hits.map((f) => f.message)).size).toBe(2);
  });

  it('a multi-line nodedef message keeps its first line and its classification', async () => {
    const { result } = await runMem({ '.archcanvas/main.yaml': y({ project: { name: 'P' } }) }, [
      { file: 'broken.yaml', message: 'Invalid YAML: Flow sequence must end with a ] at line 6, column 1:\n\n  bad: [\n\n^\n' },
      { file: 'invalid.yaml', message: 'Schema validation failed: metadata.name: required\nmore detail' },
    ]);
    const byFile = (f: string) => result.findings.find((x) => x.file === `.archcanvas/nodedefs/${f}`);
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
