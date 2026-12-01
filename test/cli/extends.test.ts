import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';

const EXT = resolve(__dirname, '../fixtures/format-v1/extends');
const fixture = (name: string) => resolve(EXT, name);

async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: EXT };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

/** Runs with `--json`; the project root is replaced so snapshots do not depend on the checkout path. */
async function json(argv: string[]) {
  const r = await cli([...argv, '--json']);
  const text = r.out.split(EXT).join('<fixtures>');
  return { code: r.code, doc: JSON.parse(text) };
}

describe('zones', () => {
  it('cluster: chain, trust levels and the zone tree', async () => {
    const { code, doc } = await json(['zones', '--root', fixture('cluster')]);
    expect(code).toBe(0);
    expect(doc.result.extends).toEqual(['app']);
    expect(doc.result.trustLevels).toEqual(['tenant', 'platform']);
    expect(doc.result.default).toBeUndefined();
    expect(doc.result.zones.map((z: any) => z.path)).toEqual(['cluster', 'cluster/platform', 'cluster/tenant']);
    expect(doc.result.zones[2]).toMatchObject({ path: 'cluster/tenant', trust: 'tenant', type: 'zone/namespace', address: 'main:tenant' });
    expect(doc).toMatchSnapshot();
  });

  it('remote-worker reports its default zone', async () => {
    const { doc } = await json(['zones', '--root', fixture('remote-worker')]);
    expect(doc.result.default).toBe('provider');
    expect(doc).toMatchSnapshot();
  });

  it('base has no zones', async () => {
    const { code, doc } = await json(['zones', '--root', fixture('base')]);
    expect(code).toBe(0);
    expect(doc.result.zones).toEqual([]);
    expect(doc.result.extends).toEqual([]);
  });

  it('text mode lists one zone per line', async () => {
    const r = await cli(['zones', '--root', fixture('cluster')]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('cluster/tenant');
  });
});

describe('crossings', () => {
  it('cluster: zone enforcement down, edge enforcement up', async () => {
    const { code, doc } = await json(['crossings', '--root', fixture('cluster')]);
    expect(code).toBe(0);
    const [up, down] = doc.result.crossings;
    expect(down).toMatchObject({ from: 'main:api', to: 'main:agent-runtime', direction: 'down', enforced: true });
    expect(down.enforcedBy[0]).toMatchObject({ source: 'zone', zone: 'cluster/tenant', kind: 'network-policy' });
    expect(up).toMatchObject({ from: 'main:agent-runtime', to: 'main:object-store', direction: 'up', enforced: true });
    expect(up.enforcedBy).toEqual([expect.objectContaining({ source: 'edge', kind: 'presigned-url' })]);
    // The extending project wrote both, so neither carries a project tag.
    expect(JSON.stringify(doc.result)).not.toContain('"project"');
    expect(doc).toMatchSnapshot();
  });

  it('remote-worker: node enforcement up, one unenforced crossing down', async () => {
    const { doc } = await json(['crossings', '--root', fixture('remote-worker')]);
    const [up, down] = doc.result.crossings;
    expect(up).toMatchObject({ from: 'main:agent-runtime', to: 'main:edge-waf', direction: 'up', enforced: true });
    expect(up.enforcedBy).toEqual([expect.objectContaining({ source: 'node', kind: 'trust-enforcer' })]);
    expect(down).toMatchObject({ from: 'main:api', to: 'main:agent-runtime', direction: 'down', enforced: false, enforcedBy: [] });
    expect(doc.result.crossings).toHaveLength(2);
    expect(doc).toMatchSnapshot();
  });

  it('--unenforced keeps only the unenforced crossings', async () => {
    const { code, doc } = await json(['crossings', '--unenforced', '--root', fixture('remote-worker')]);
    expect(code).toBe(0);
    expect(doc.result.crossings.map((c: any) => `${c.from}>${c.to}`)).toEqual(['main:api>main:agent-runtime']);
    expect(doc).toMatchSnapshot();
  });

  it('local and base have none', async () => {
    for (const name of ['local', 'base']) {
      const { code, doc } = await json(['crossings', '--root', fixture(name)]);
      expect(code).toBe(0);
      expect(doc.result.crossings).toEqual([]);
    }
  });

  it('text mode marks unenforced crossings', async () => {
    const r = await cli(['crossings', '--root', fixture('remote-worker')]);
    expect(r.out).toContain('UNENFORCED');
  });
});

describe('crossings: enforcement written by a base', () => {
  it('tags enforcedBy entries from the base with its project name (rule 7)', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-extends-')));
    try {
      for (const [rel, text] of Object.entries({
        'base/.archcanvas/main.yaml': [
          'apiVersion: v1',
          'project: { name: Core }',
          'trustLevels: [low, high]',
          'nodes:',
          '  - { id: outer, type: zone/environment, trust: low, contains: [a] }',
          '  - { id: inner, type: zone/environment, trust: high, contains: [b], enforcedBy: [{ kind: firewall }] }',
          '  - { id: a, type: compute/service }',
          '  - { id: b, type: compute/service }',
          'edges:',
          '  - { from: { node: a }, to: { node: b }, enforcedBy: [{ kind: mtls }] }',
          '',
        ].join('\n'),
        'ext/.archcanvas/main.yaml': 'apiVersion: v1\nextends: app\nprojects: { app: { path: ../base } }\n',
      })) {
        const p = join(dir, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, text);
      }
      const { code, doc } = await json(['crossings', '--root', join(dir, 'ext')]);
      expect(code).toBe(0);
      expect(doc.result.crossings).toHaveLength(1);
      expect(doc.result.crossings[0].enforcedBy).toEqual([
        { source: 'zone', zone: 'inner', kind: 'firewall', project: 'app' },
        { source: 'edge', kind: 'mtls', project: 'app' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('placement', () => {
  it('cluster: agent-runtime is contained by the tenant zone', async () => {
    const { code, doc } = await json(['placement', 'main:agent-runtime', '--root', fixture('cluster')]);
    expect(code).toBe(0);
    expect(doc.result).toEqual({
      address: 'main:agent-runtime',
      zone: 'cluster/tenant',
      trustZone: 'cluster/tenant',
      trust: 'tenant',
      via: 'contained',
    });
  });

  it('remote-worker: agent-runtime sits in customer-host', async () => {
    const { doc } = await json(['placement', 'main:agent-runtime', '--root', fixture('remote-worker')]);
    expect(doc.result).toMatchObject({ zone: 'customer-host', trust: 'untrusted', via: 'contained' });
    expect(doc).toMatchSnapshot();
  });

  it('remote-worker: edge-waf, added only by the patch, is placed', async () => {
    const { code, doc } = await json(['placement', 'main:edge-waf', '--root', fixture('remote-worker')]);
    expect(code).toBe(0);
    expect(doc.result).toMatchObject({ address: 'main:edge-waf', zone: 'provider', trust: 'platform', via: 'contained' });
  });

  it('base: nothing is placed', async () => {
    const { doc } = await json(['placement', 'main:api', '--root', fixture('base')]);
    expect(doc.result).toEqual({ address: 'main:api', via: 'unplaced' });
  });

  it('an unparseable address is address-invalid (exit 2)', async () => {
    for (const bad of ['main:', ':api']) {
      const { code, doc } = await json(['placement', bad, '--root', fixture('cluster')]);
      expect(code).toBe(2);
      expect(doc.error.code).toBe('address-invalid');
    }
  });

  it('an address not in the view is address-unknown (exit 2)', async () => {
    const { code, doc } = await json(['placement', 'main:nope', '--root', fixture('cluster')]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('address-unknown');
  });

  it('a bare canvas name with no ref node is address-unknown', async () => {
    const { code, doc } = await json(['placement', 'main', '--root', fixture('cluster')]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('address-unknown');
  });
});

describe('resolve', () => {
  it('remote-worker: the merged root canvas', async () => {
    const { code, doc } = await json(['resolve', '--root', fixture('remote-worker')]);
    expect(code).toBe(0);
    expect(doc.result.canvas).toBe('main');
    const { nodes, edges } = doc.result.content;
    expect(nodes.find((n: any) => n.id === 'object-store').args.provider).toBe('MinIO');
    expect(nodes.find((n: any) => n.id === 'edge-waf')).toBeDefined();
    expect(edges.some((e: any) => e.from.node === 'agent-runtime' && e.to.node === 'object-store')).toBe(false);
    expect(doc.result.content.extends).toBeUndefined();
    expect(doc).toMatchSnapshot();
  });

  it('text mode prints YAML without extends', async () => {
    const r = await cli(['resolve', '--root', fixture('remote-worker')]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('id: edge-waf');
    expect(r.out).not.toContain('extends');
    expect(r.out).not.toContain('remove:');
  });

  it('--canvas accepts the name with or without .yaml', async () => {
    const a = await json(['resolve', '--canvas', 'main', '--root', fixture('cluster')]);
    const b = await json(['resolve', '--canvas', 'main.yaml', '--root', fixture('cluster')]);
    expect(a.code).toBe(0);
    expect(b.doc.result.canvas).toBe('main');
    expect(b.doc.result.content).toEqual(a.doc.result.content);
  });

  it('an unknown canvas is canvas-unknown (exit 2)', async () => {
    const { code, doc } = await json(['resolve', '--canvas', 'nope', '--root', fixture('cluster')]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('canvas-unknown');
  });
});

/** Writes `files` (paths relative to a fresh temp folder) and returns the folder. */
function tempProjects(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-extends-')));
  for (const [rel, text] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, text);
  }
  return dir;
}

const NESTED_BASE = {
  'base/.archcanvas/main.yaml': [
    'apiVersion: v1',
    'project: { name: Base }',
    'nodes:',
    '  - { id: gateway, type: network/api-gateway }',
    '  - { id: svc, ref: svc.yaml }',
    'edges:',
    "  - { from: { node: gateway }, to: { node: '@svc/api' }, protocol: HTTPS }",
    '',
  ].join('\n'),
  'base/.archcanvas/svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\nnodes:\n  - { id: api, type: compute/service }\n',
};
const EXTENDS_BASE = 'apiVersion: v1\nextends: app\nprojects: { app: { path: ../base } }\n';

describe('a patch cannot change what kind of node a base node is', () => {
  it('type on a base ref node is file-invalid on the patch', async () => {
    const dir = tempProjects({
      ...NESTED_BASE,
      'ext/.archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - { id: svc, type: compute/worker }\n`,
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')]);
      expect(code).toBe(1);
      const hits = doc.result.findings.filter((f: any) => f.id === 'file-invalid');
      expect(hits).toEqual([expect.objectContaining({ file: '.archcanvas/main.yaml' })]);
      expect(hits[0].message).toContain("'svc'");
      const resolved = await json(['resolve', '--root', join(dir, 'ext')]);
      expect(resolved.doc.result.content.nodes.find((n: any) => n.id === 'svc')).toEqual({ id: 'svc', ref: 'svc.yaml' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ref on a base inline node is file-invalid on the patch, and the base node is kept', async () => {
    const dir = tempProjects({
      ...NESTED_BASE,
      'ext/.archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - { id: gateway, ref: gw.yaml }\n`,
      'ext/.archcanvas/gw.yaml': 'apiVersion: v1\nnodes:\n  - { id: inner, type: compute/service }\n',
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')]);
      expect(code).toBe(1);
      const hits = doc.result.findings.filter((f: any) => f.id === 'file-invalid');
      expect(hits).toEqual([expect.objectContaining({ file: '.archcanvas/main.yaml' })]);
      expect(hits[0].message).toContain("'gateway'");
      const resolved = await json(['resolve', '--root', join(dir, 'ext')]);
      expect(resolved.doc.result.content.nodes.find((n: any) => n.id === 'gateway')).toEqual({ id: 'gateway', type: 'network/api-gateway' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a subsystem that fails to load is reported, not silently skipped', () => {
  it('a base subsystem that is missing gives a finding, and its crossings are skipped', async () => {
    const dir = tempProjects({
      'base/.archcanvas/main.yaml': NESTED_BASE['base/.archcanvas/main.yaml'],
      'ext/.archcanvas/main.yaml': [
        EXTENDS_BASE.trimEnd(),
        'trustLevels: [low, high]',
        'nodes:',
        '  - { id: edge, type: zone/network, trust: low, contains: [gateway] }',
        '  - { id: core, type: zone/network, trust: high, contains: [svc] }',
        '',
      ].join('\n'),
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')]);
      expect(code).toBe(1);
      const ids = doc.result.findings.map((f: any) => f.id);
      expect(ids).toContain('ref-load-failed');
      expect(doc.result.findings.find((f: any) => f.id === 'ref-load-failed').message).toContain('svc.yaml');
      expect(ids.filter((i: string) => /^(trust-|node-unplaced|access-rule)/.test(i))).toEqual([]);
      const crossings = await json(['crossings', '--root', join(dir, 'ext')]);
      expect(crossings.doc.result.crossings).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
