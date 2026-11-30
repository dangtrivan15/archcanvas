import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';

const WORKED = resolve(__dirname, '../fixtures/format-v1/worked-example');
let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-deployments-')));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: tmp };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

async function json(argv: string[], root = WORKED) {
  const r = await cli([...argv, '--json', '--root', root]);
  return { code: r.code, doc: JSON.parse(r.out), text: r.out };
}

/** Replace the machine-specific root so the envelope is snapshot-stable. */
const normalized = (doc: any) => ({ ...doc, root: '<root>' });

describe('deployments', () => {
  it('three entries, zones with paths', async () => {
    const { code, doc } = await json(['deployments']);
    expect(code).toBe(0);
    expect(doc.result.deployments.map((d: any) => d.name)).toEqual(['cluster', 'local', 'remote-worker']);
    const cluster = doc.result.deployments[0];
    expect(cluster.trustLevels).toEqual(['tenant', 'platform']);
    expect(cluster.default).toBe('platform');
    expect(cluster.zones.map((z: any) => z.path)).toEqual(['cluster', 'cluster/platform', 'cluster/tenant']);
    expect(cluster.zones.find((z: any) => z.path === 'cluster/tenant')).toMatchObject({ trust: 'tenant', type: 'zone/namespace' });
    expect(doc.result.skipped).toEqual([]);
    expect(normalized(doc)).toMatchSnapshot();
  });

  it('a broken deployment file appears under skipped', async () => {
    cpSync(WORKED, tmp, { recursive: true });
    writeFileSync(join(tmp, '.archcanvas', 'deployments', 'bad.yaml'), 'zones: [unclosed\n');
    const { code, doc } = await json(['deployments'], tmp);
    expect(code).toBe(0);
    expect(doc.result.deployments).toHaveLength(3);
    expect(doc.result.skipped).toHaveLength(1);
    expect(doc.result.skipped[0]).toMatchObject({ name: 'bad', file: '.archcanvas/deployments/bad.yaml' });
    expect(doc.result.skipped[0].finding.id).toBe('file-unparseable');
    expect(JSON.stringify(doc)).not.toContain('null');
  });

  it('a v0 project with no deployments: deployments -> []', async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(join(tmp, '.archcanvas', 'main.yaml'), 'project:\n  name: V0\nnodes:\n  - id: api\n    type: compute/service\n');
    const d = await json(['deployments'], tmp);
    expect(d.code).toBe(0);
    expect(d.doc.result).toEqual({ deployments: [], skipped: [] });
    const p = await json(['placement', 'main:api'], tmp);
    expect(p.code).toBe(0);
    expect(p.doc.result).toEqual({ address: 'main:api', placements: [] });
  });

  it('text mode prints one line per deployment', async () => {
    const r = await cli(['deployments', '--root', WORKED]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('cluster');
    expect(r.out).toContain('remote-worker');
  });
});

describe('crossings', () => {
  it('local: []', async () => {
    const { code, doc } = await json(['crossings', '--deployment', 'local']);
    expect(code).toBe(0);
    expect(doc.result).toEqual({ deployment: 'local', crossings: [] });
    expect(normalized(doc)).toMatchSnapshot();
  });

  it('cluster: both crossings, zones, directions, enforcement', async () => {
    const { code, doc } = await json(['crossings', '--deployment', 'cluster']);
    expect(code).toBe(0);
    const [up, down] = doc.result.crossings;
    expect(up).toMatchObject({
      from: 'main:agent-runtime', to: 'main:object-store', direction: 'up', enforced: true,
      fromZone: 'cluster/tenant', toZone: 'cluster/platform',
      fromTrustZone: 'cluster/tenant', toTrustZone: 'cluster/platform',
    });
    expect(up.enforcedBy[0].source).toBe('crossing');
    expect(down).toMatchObject({
      from: 'main:api', to: 'main:agent-runtime', direction: 'down', enforced: true,
      fromZone: 'cluster/platform', toZone: 'cluster/tenant',
      fromTrustZone: 'cluster/platform', toTrustZone: 'cluster/tenant',
    });
    expect(down.enforcedBy[0]).toMatchObject({ source: 'zone', zone: 'cluster/tenant', kind: 'network-policy' });
    expect(down).not.toHaveProperty('canvas');
    expect(JSON.stringify(doc)).not.toContain('null');
    expect(normalized(doc)).toMatchSnapshot();
  });

  it('remote-worker: both unenforced', async () => {
    const { doc } = await json(['crossings', '--deployment', 'remote-worker']);
    expect(doc.result.crossings.map((c: any) => [c.direction, c.enforced])).toEqual([
      ['up', false],
      ['down', false],
    ]);
    expect(normalized(doc)).toMatchSnapshot();
  });

  it('remote-worker --unenforced: 2 crossings; cluster --unenforced: 0', async () => {
    const r = await json(['crossings', '--deployment', 'remote-worker', '--unenforced']);
    expect(r.doc.result.crossings).toHaveLength(2);
    expect(normalized(r.doc)).toMatchSnapshot();
    const c = await json(['crossings', '--deployment', 'cluster', '--unenforced']);
    expect(c.doc.result.crossings).toEqual([]);
  });

  it('missing --deployment: exit 2 usage', async () => {
    const { code, doc } = await json(['crossings']);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('usage');
  });

  it('unknown deployment: exit 2 deployment-unknown', async () => {
    const { code, doc } = await json(['crossings', '--deployment', 'nope']);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('deployment-unknown');
    expect(doc.command).toBe('crossings');
  });

  it('skipped deployment: exit 2 deployment-unloadable', async () => {
    cpSync(WORKED, tmp, { recursive: true });
    writeFileSync(join(tmp, '.archcanvas', 'deployments', 'bad.yaml'), 'zones: [unclosed\n');
    const { code, doc } = await json(['crossings', '--deployment', 'bad'], tmp);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('deployment-unloadable');
    expect(doc.error.message.length).toBeGreaterThan(0);
  });
});

describe('placement', () => {
  it('main:agent-runtime across the three deployments', async () => {
    const { code, doc } = await json(['placement', 'main:agent-runtime']);
    expect(code).toBe(0);
    expect(doc.result.address).toBe('main:agent-runtime');
    const by = Object.fromEntries(doc.result.placements.map((p: any) => [p.deployment, p]));
    expect(doc.result.placements.map((p: any) => p.deployment)).toEqual(['cluster', 'local', 'remote-worker']);
    expect(by.cluster).toMatchObject({ zone: 'cluster/tenant', trustZone: 'cluster/tenant', trust: 'tenant', via: 'explicit' });
    expect(by.local).toMatchObject({ zone: 'host', via: 'default' });
    expect(by['remote-worker']).toMatchObject({ zone: 'customer-host', via: 'explicit' });
    expect(JSON.stringify(doc)).not.toContain('null');
    expect(normalized(doc)).toMatchSnapshot();
  });

  it.each(['a:', ':b'])('%s: exit 2 address-invalid', async (addr) => {
    const { code, doc } = await json(['placement', addr]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('address-invalid');
  });

  it('bad:: parses, so it is address-unknown', async () => {
    const { code, doc } = await json(['placement', 'bad::']);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('address-unknown');
  });

  it("a node id containing ':' is addressable", async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(join(tmp, '.archcanvas', 'main.yaml'), 'project:\n  name: C\nnodes:\n  - id: "a:b"\n    type: compute/service\n');
    mkdirSync(join(tmp, '.archcanvas', 'deployments'));
    writeFileSync(
      join(tmp, '.archcanvas', 'deployments', 'dev.yaml'),
      'kind: Deployment\napiVersion: v1\ntrustLevels: [operator]\ndefault: host\nzones:\n  - id: host\n    trust: operator\n',
    );
    const { code, doc } = await json(['placement', 'main:a:b'], tmp);
    expect(code).toBe(0);
    expect(doc.result.address).toBe('main:a:b');
    expect(doc.result.placements[0]).toMatchObject({ deployment: 'dev', zone: 'host', via: 'default' });
  });

  it('main:nope exit 2 address-unknown', async () => {
    const { code, doc } = await json(['placement', 'main:nope']);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('address-unknown');
  });

  it('main (no ref node): address-unknown with a hint', async () => {
    const { code, doc } = await json(['placement', 'main']);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('address-unknown');
    expect(doc.error.message).toContain('<canvas>:<node-id>');
  });

  it('a canvas address reports its ref node', async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(
      join(tmp, '.archcanvas', 'main.yaml'),
      'project:\n  name: R\nnodes:\n  - id: sub\n    ref: svc.yaml\n',
    );
    writeFileSync(join(tmp, '.archcanvas', 'svc.yaml'), 'nodes:\n  - id: a\n    type: compute/service\n');
    mkdirSync(join(tmp, '.archcanvas', 'deployments'));
    writeFileSync(
      join(tmp, '.archcanvas', 'deployments', 'dev.yaml'),
      'kind: Deployment\napiVersion: v1\ndefault: host\nzones:\n  - id: host\n    trust: operator\ntrustLevels: [operator]\n',
    );
    const { code, doc } = await json(['placement', 'svc'], tmp);
    expect(code).toBe(0);
    expect(doc.result.address).toBe('main:sub');
    expect(doc.result.placements[0]).toMatchObject({ deployment: 'dev', zone: 'host' });
  });
});
