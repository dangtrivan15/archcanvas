import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';
import { parseCanvas } from '@/storage/yamlCodec';
import type { FakeGitHub } from '../helpers/fakeGitHub';
import { cliIo, copyFixtureGroup, fixtureGitHub, folderGitHub, pinYaml } from '../helpers/fixturePins';

// Temp copies of the fixture groups: the CLI writes downloaded copies into the project it opens.
let EXT: string;
let APPEND: string;
beforeAll(() => {
  EXT = copyFixtureGroup('extends');
  APPEND = copyFixtureGroup('extends-append');
});
afterAll(() => {
  rmSync(EXT, { recursive: true, force: true });
  rmSync(APPEND, { recursive: true, force: true });
});
const fixture = (name: string) => join(EXT, name);

/** GitHub as the fake serves it: the fixture repositories, or a tempProjects folder as `fixtures/temp`. */
async function cli(argv: string[], github: FakeGitHub = fixtureGitHub()) {
  const io = cliIo(EXT, github);
  const code = await run(argv, io);
  return { code, out: io.out.join(''), err: io.err.join('') };
}

/** Runs with `--json`; the project root is replaced so snapshots do not depend on the temp folder. */
async function json(argv: string[], github?: FakeGitHub) {
  const r = await cli([...argv, '--json'], github);
  const text = r.out.split(EXT).join('<fixtures>');
  return { code: r.code, doc: JSON.parse(text) };
}

/** Serves a tempProjects folder as the repository `fixtures/temp`; read when called, so call it after writing. */
const tempGitHub = (dir: string) => folderGitHub({ temp: dir });
/** `extends: app`, pinned to the folder `base` of a tempProjects folder. */
const EXTENDS_BASE = `apiVersion: v1\nextends: app\nprojects: { app: ${pinYaml('temp', 'base')} }\n`;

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

  it('remote-worker lists its zones and no default', async () => {
    const { doc } = await json(['zones', '--root', fixture('remote-worker')]);
    expect(doc.result.default).toBeUndefined();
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
        'base/archcanvas/main.yaml': [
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
        'ext/archcanvas/main.yaml': EXTENDS_BASE,
      })) {
        const p = join(dir, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeProjectFile(p, text);
      }
      const { code, doc } = await json(['crossings', '--root', join(dir, 'ext')], tempGitHub(dir));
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

describe('crossings: two edges that differ only by job', () => {
  it('each crossing is attributed to its own edge, and prints its jobs', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-extends-')));
    try {
      for (const [rel, text] of Object.entries({
        'base/archcanvas/main.yaml': [
          'apiVersion: v1',
          'project: { name: Core }',
          'trustLevels: [low, high]',
          'nodes:',
          '  - { id: outer, type: zone/environment, trust: low, contains: [a] }',
          '  - { id: inner, type: zone/environment, trust: high, contains: [b] }',
          '  - { id: a, type: compute/service }',
          '  - { id: b, type: compute/service }',
          'edges:',
          '  - { from: { node: a }, to: { node: b, job: first } }',
          '  - { from: { node: a }, to: { node: b, job: second }, enforcedBy: [{ kind: mtls }] }',
          '',
        ].join('\n'),
        'ext/archcanvas/main.yaml': EXTENDS_BASE,
      })) {
        const p = join(dir, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeProjectFile(p, text);
      }
      const { code, doc } = await json(['crossings', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(0);
      const [first, second] = doc.result.crossings;
      expect(first).toMatchObject({ toJob: 'first', enforced: false, enforcedBy: [] });
      expect(second).toMatchObject({ toJob: 'second', enforced: true });
      expect(second.enforcedBy).toEqual([{ source: 'edge', kind: 'mtls', project: 'app' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('placement', () => {
  it('text mode prints a header row, then the row', async () => {
    const r = await cli(['placement', 'main:agent-runtime', '--root', fixture('cluster')]);
    expect(r.code).toBe(0);
    const [head, row, ...rest] = r.out.trimEnd().split('\n');
    expect(head).toBe('ADDRESS  ZONE  TRUST-ZONE  TRUST  VIA');
    expect(row.startsWith('main:agent-runtime  ')).toBe(true);
    expect(rest).toEqual([]);
    expect(r.out).toMatchSnapshot();
  });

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
    // The base writes no paths, so nothing needs a project tag.
    expect(doc.result.pathOrigins).toEqual([]);
    expect(doc).toMatchSnapshot();
  });

  it('text mode prints YAML without extends', async () => {
    const r = await cli(['resolve', '--root', fixture('remote-worker')]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('id: edge-waf');
    expect(r.out).not.toMatch(/^extends:/m);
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
    writeProjectFile(p, text);
  }
  return dir;
}

const NESTED_BASE = {
  'base/archcanvas/main.yaml': [
    'apiVersion: v1',
    'project: { name: Base }',
    'nodes:',
    '  - { id: gateway, type: network/api-gateway }',
    '  - { id: svc, ref: svc.yaml }',
    'edges:',
    "  - { from: { node: gateway }, to: { node: '@svc/api' }, protocol: HTTPS }",
    '',
  ].join('\n'),
  'base/archcanvas/svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\nnodes:\n  - { id: api, type: compute/service }\n',
};

describe('a patch cannot change what kind of node a base node is', () => {
  it('type on a base ref node is file-invalid on the patch', async () => {
    const dir = tempProjects({
      ...NESTED_BASE,
      'ext/archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - { id: svc, type: compute/worker }\n`,
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(1);
      const hits = doc.result.findings.filter((f: any) => f.id === 'file-invalid');
      expect(hits).toEqual([expect.objectContaining({ file: 'archcanvas/main.yaml' })]);
      expect(hits[0].message).toContain("'svc'");
      const resolved = await json(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(resolved.doc.result.content.nodes.find((n: any) => n.id === 'svc')).toEqual({ id: 'svc', ref: 'svc.yaml' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ref on a base inline node is file-invalid on the patch, and the base node is kept', async () => {
    const dir = tempProjects({
      ...NESTED_BASE,
      'ext/archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - { id: gateway, ref: gw.yaml }\n`,
      'ext/archcanvas/gw.yaml': 'apiVersion: v1\nnodes:\n  - { id: inner, type: compute/service }\n',
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(1);
      const hits = doc.result.findings.filter((f: any) => f.id === 'file-invalid');
      expect(hits).toEqual([expect.objectContaining({ file: 'archcanvas/main.yaml' })]);
      expect(hits[0].message).toContain("'gateway'");
      const resolved = await json(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(resolved.doc.result.content.nodes.find((n: any) => n.id === 'gateway')).toEqual({ id: 'gateway', type: 'network/api-gateway' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a subsystem that fails to load is reported, not silently skipped', () => {
  it('a base subsystem that is missing gives a finding, and its crossings are skipped', async () => {
    const dir = tempProjects({
      'base/archcanvas/main.yaml': NESTED_BASE['base/archcanvas/main.yaml'],
      'ext/archcanvas/main.yaml': [
        EXTENDS_BASE.trimEnd(),
        'trustLevels: [low, high]',
        'nodes:',
        '  - { id: edge, type: zone/network, trust: low, contains: [gateway] }',
        '  - { id: core, type: zone/network, trust: high, contains: [svc] }',
        '',
      ].join('\n'),
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(1);
      const ids = doc.result.findings.map((f: any) => f.id);
      expect(ids).toContain('ref-load-failed');
      expect(doc.result.findings.find((f: any) => f.id === 'ref-load-failed').message).toContain('svc.yaml');
      expect(ids.filter((i: string) => /^(trust-|node-unplaced|access-rule)/.test(i))).toEqual([]);
      const crossings = await json(['crossings', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(crossings.doc.result.crossings).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolve: paths a base wrote (rule 7)', () => {
  const files = {
    'base/archcanvas/main.yaml': [
      'apiVersion: v1',
      'project: { name: Core }',
      'codeRefs: [src/]',
      'trustLevels: [low]',
      'nodes:',
      '  - { id: a, type: compute/service, codeRefs: [src/a.ts] }',
      '  - { id: b, type: compute/service }',
      '  - { id: z, type: zone/network, trust: low, contains: [a], decision: docs/z.md, enforcedBy: [{ kind: fw }] }',
      'edges:',
      '  - { from: { node: a }, to: { node: b }, enforcedBy: [{ kind: mtls, decision: docs/mtls.md }] }',
      'entities:',
      '  - { name: Order, codeRefs: [src/order.ts] }',
      '',
    ].join('\n'),
    // The extension writes its own codeRefs on b and its own enforcedBy on z: neither is listed.
    'ext/archcanvas/main.yaml': [
      EXTENDS_BASE.trimEnd(),
      'nodes:',
      '  - { id: b, codeRefs: [ext/b.ts] }',
      '  - { id: z, enforcedBy: [{ kind: policy }] }',
      '',
    ].join('\n'),
  };
  const expected = [
    { address: 'main', field: 'codeRefs', index: 0, project: 'app' },
    { address: 'main:a', field: 'codeRefs', index: 0, project: 'app' },
    { address: 'main:a→main:b', field: 'enforcedBy', index: 0, project: 'app' },
    { address: 'main:z', field: 'decision', project: 'app' },
  ];

  it('--json lists each path value a base wrote in pathOrigins, sorted', async () => {
    const dir = tempProjects(files);
    try {
      const { code, doc } = await json(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(0);
      expect(doc.result.pathOrigins).toEqual(expected);
      // Values are printed as written.
      expect(doc.result.content.nodes.find((n: any) => n.id === 'a').codeRefs).toEqual(['src/a.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('text output lists them in a leading comment, and the canvas still parses', async () => {
    const dir = tempProjects(files);
    try {
      const r = await cli(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(r.code).toBe(0);
      expect(r.out.split('\n').slice(0, 4)).toEqual([
        "# main codeRefs[0]: from project 'app'",
        "# main:a codeRefs[0]: from project 'app'",
        "# main:a→main:b enforcedBy[0]: from project 'app'",
        "# main:z decision: from project 'app'",
      ]);
      const { doc } = await json(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(parseCanvas(r.out).data).toEqual(doc.result.content);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolve prints the origin of a base\'s job', async () => {
    const dir = tempProjects({
      'base/archcanvas/main.yaml': [
        'apiVersion: v1',
        'project: { name: Core }',
        'nodes:',
        '  - id: pg',
        '    type: compute/service',
        '    jobs:',
        '      - { type: data/database, name: db, codeRefs: [src/db.ts] }',
        '',
      ].join('\n'),
      'ext/archcanvas/main.yaml': EXTENDS_BASE,
    });
    try {
      const { doc } = await json(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(doc.result.pathOrigins).toEqual([{ address: 'main:pg', field: 'jobs', index: 0, project: 'app' }]);
      const r = await cli(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(r.out).toContain("# main:pg jobs[0]: from project 'app'");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a project with no base has none, and no comment', async () => {
    const { doc } = await json(['resolve', '--root', fixture('base')]);
    expect(doc.result.pathOrigins).toEqual([]);
    const r = await cli(['resolve', '--root', fixture('base')]);
    expect(r.out.startsWith('#')).toBe(false);
  });
});

describe('validate: a finding about a base file carries project', () => {
  it('in --json and in text mode', async () => {
    const dir = tempProjects({
      'base/archcanvas/main.yaml': NESTED_BASE['base/archcanvas/main.yaml'],
      'ext/archcanvas/main.yaml': EXTENDS_BASE,
    });
    try {
      const { doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      const f = doc.result.findings.find((x: any) => x.id === 'ref-load-failed');
      expect(f).toMatchObject({ file: 'archcanvas/main.yaml', project: 'app' });
      const r = await cli(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(r.out).toContain("ref-load-failed [project app: archcanvas/main.yaml]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a __proto__ key in a patch', () => {
  it('in a subsystem patch is file-invalid on that file, and the base node stays', async () => {
    const dir = tempProjects({
      ...NESTED_BASE,
      'ext/archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - { id: svc, ref: svc-patch.yaml }\n`,
      'ext/archcanvas/svc-patch.yaml': 'apiVersion: v1\nnodes:\n  - id: api\n    __proto__: { remove: true }\n',
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(1);
      const hits = doc.result.findings.filter((f: any) => f.id === 'file-invalid');
      expect(hits).toEqual([expect.objectContaining({ file: 'archcanvas/svc-patch.yaml' })]);
      expect(hits[0].message).toContain('__proto__');
      const svc = await json(['resolve', '--canvas', 'svc', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(svc.doc.result.content.nodes.map((n: any) => n.id)).toEqual(['api']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('in main.yaml makes the project unloadable (exit 2)', async () => {
    const dir = tempProjects({
      ...NESTED_BASE,
      'ext/archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - id: gateway\n    __proto__: { remove: true }\n`,
    });
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(2);
      expect(doc.error.code).toBe('project-unloadable');
      expect(doc.error.message).toContain('__proto__');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('{ append } through a three-project chain (fixture extends-append)', () => {
  it('resolve --json lists one origin per entry a base wrote, with its index', async () => {
    const { code, doc } = await json(['resolve', '--root', join(APPEND, 'onprem')]);
    expect(code).toBe(0);
    expect(doc.result.content.nodes.find((n: any) => n.id === 'api').codeRefs).toEqual([
      'src/api.go',
      'src/cloud-api.go',
      'src/onprem-api.go',
    ]);
    // onprem's own entries (api codeRefs[2], the edge's vpn entry) are not listed.
    expect(doc.result.pathOrigins).toEqual([
      { address: 'main', field: 'codeRefs', index: 0, project: 'core' },
      { address: 'main', field: 'codeRefs', index: 1, project: 'cloud' },
      { address: 'main:api', field: 'codeRefs', index: 0, project: 'core' },
      { address: 'main:api', field: 'codeRefs', index: 1, project: 'cloud' },
      { address: 'main:private', field: 'enforcedBy', index: 0, project: 'core' },
      { address: 'main:private', field: 'enforcedBy', index: 1, project: 'cloud' },
      { address: 'main:web→main:api', field: 'enforcedBy', index: 0, project: 'core' },
    ]);
  });

  it('resolve text mode prints <field>[<index>] comments', async () => {
    const r = await cli(['resolve', '--root', join(APPEND, 'onprem')]);
    expect(r.code).toBe(0);
    expect(r.out.split('\n').slice(0, 7)).toEqual([
      "# main codeRefs[0]: from project 'core'",
      "# main codeRefs[1]: from project 'cloud'",
      "# main:api codeRefs[0]: from project 'core'",
      "# main:api codeRefs[1]: from project 'cloud'",
      "# main:private enforcedBy[0]: from project 'core'",
      "# main:private enforcedBy[1]: from project 'cloud'",
      "# main:web→main:api enforcedBy[0]: from project 'core'",
    ]);
  });

  it('crossings tags each enforcedBy entry with the base that wrote it', async () => {
    const { code, doc } = await json(['crossings', '--root', join(APPEND, 'onprem')]);
    expect(code).toBe(0);
    expect(doc.result.crossings).toHaveLength(1);
    expect(doc.result.crossings[0]).toMatchObject({ from: 'main:web', to: 'main:api', direction: 'up', enforced: true });
    expect(doc.result.crossings[0].enforcedBy).toEqual([
      { source: 'zone', zone: 'private', kind: 'firewall', decision: 'docs/firewall.md', project: 'core' },
      { source: 'zone', zone: 'private', kind: 'waf', decision: 'docs/waf.md', project: 'cloud' },
      { source: 'edge', kind: 'mtls', decision: 'docs/mtls.md', project: 'core' },
      { source: 'edge', kind: 'vpn', decision: 'docs/vpn.md' },
    ]);
  });

  it.each(['core', 'cloud', 'onprem'])('validate %s finds no missing paths', async (name) => {
    const { doc } = await json(['validate', '--root', join(APPEND, name)]);
    const paths = doc.result.findings.filter((f: any) => /^(coderef|decision)-/.test(f.id));
    expect(paths).toEqual([]);
  });
});

describe('null in a patch deletes the field', () => {
  const files = {
    'base/archcanvas/main.yaml': [
      'apiVersion: v1',
      'project: { name: Base }',
      'description: the base',
      'codeRefs: [src/]',
      'nodes:',
      '  - id: api',
      '    type: compute/service',
      '    description: the api',
      '    codeRefs: [src/api.ts]',
      '    args: { language: Go }',
      '    position: { x: 1, y: 2 }',
      '  - { id: db, type: data/database }',
      '  - { id: svc, ref: svc.yaml, codeRefs: [src/svc.ts] }',
      'edges:',
      '  - { from: { node: api }, to: { node: db }, protocol: SQL, label: reads, enforcedBy: [{ kind: mtls }] }',
      'entities:',
      '  - { name: Order, description: an order, codeRefs: [src/order.ts] }',
      '',
    ].join('\n'),
    'base/archcanvas/svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\ndescription: a subsystem\n',
    'ext/archcanvas/main.yaml': [
      EXTENDS_BASE.trimEnd(),
      'description: null',
      'codeRefs: null',
      'nodes:',
      '  - { id: api, description: null, codeRefs: null, args: null, position: null }',
      '  - { id: svc, codeRefs: null }',
      'edges:',
      '  - { from: { node: api }, to: { node: db }, label: null, enforcedBy: null }',
      'entities:',
      '  - { name: Order, codeRefs: null }',
      '',
    ].join('\n'),
  };

  it('on node, ref node, edge, entity and canvas fields, parsed from the patch file', async () => {
    const dir = tempProjects(files);
    try {
      const { code, doc } = await json(['resolve', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(0);
      const content = doc.result.content;
      expect(content.description).toBeUndefined();
      expect(content.codeRefs).toBeUndefined();
      expect(content.nodes.find((n: any) => n.id === 'api')).toEqual({ id: 'api', type: 'compute/service' });
      expect(content.nodes.find((n: any) => n.id === 'svc')).toEqual({ id: 'svc', ref: 'svc.yaml' });
      expect(content.edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, protocol: 'SQL' }]);
      expect(content.entities).toEqual([{ name: 'Order', description: 'an order' }]);
      // A deleted path field leaves no origin behind.
      expect(doc.result.pathOrigins).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validate loads the project instead of rejecting the patch', async () => {
    const dir = tempProjects(files);
    try {
      const { code, doc } = await json(['validate', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).not.toBe(2);
      expect(doc.result.findings.filter((f: any) => f.id === 'file-invalid')).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('in a subsystem patch file too', async () => {
    const dir = tempProjects({
      ...files,
      'ext/archcanvas/main.yaml': `${EXTENDS_BASE}nodes:\n  - { id: svc, ref: svc-patch.yaml }\n`,
      'ext/archcanvas/svc-patch.yaml': 'apiVersion: v1\ndescription: null\n',
    });
    try {
      const { code, doc } = await json(['resolve', '--canvas', 'svc', '--root', join(dir, 'ext')], tempGitHub(dir));
      expect(code).toBe(0);
      expect(doc.result.content.description).toBeUndefined();
      expect(doc.result.content.type).toBe('compute/service');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('crossings: callback edges', () => {
  it('lists a callback edge and marks it callback: true in JSON', async () => {
    const dir = tempProjects({
      'p/archcanvas/main.yaml': [
        'apiVersion: v1',
        'project: { name: P }',
        'trustLevels: [low, high]',
        'nodes:',
        '  - { id: outer, type: zone/environment, trust: low, contains: [a] }',
        '  - { id: inner, type: zone/environment, trust: high, contains: [b] }',
        '  - { id: a, type: compute/service }',
        '  - { id: b, type: compute/service }',
        'edges:',
        '  - { from: { node: a }, to: { node: b } }',
        '  - { from: { node: b }, to: { node: a }, callback: true }',
        '',
      ].join('\n'),
    });
    try {
      const out: string[] = [];
      const io: CliIo = { stdout: (s) => out.push(s), stderr: () => {}, cwd: dir };
      await run(['crossings', '--root', join(dir, 'p'), '--json'], io);
      const crossings = JSON.parse(out.join('')).result.crossings;
      const fwd = crossings.find((c: any) => c.from === 'main:a');
      const back = crossings.find((c: any) => c.from === 'main:b');
      expect(back).toMatchObject({ direction: 'down', callback: true });
      expect('callback' in fwd).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function nodeDefYaml(ns: string, name: string, version: string, tags: string[] = []): string {
  return [
    'kind: NodeDef',
    'apiVersion: v1',
    'metadata:',
    `  name: ${name}`,
    `  namespace: ${ns}`,
    `  version: ${version}`,
    `  displayName: ${name} ${version}`,
    '  description: test copy',
    '  icon: Shield',
    '  shape: octagon',
    ...(tags.length ? [`  tags: [${tags.join(', ')}]`] : []),
    'spec: {}',
    '',
  ].join('\n');
}

const lockOfficial = (key: string, version: string) =>
  `lockfileVersion: 1\nresolvedAt: "2026-01-01T00:00:00.000Z"\nentries:\n  ${key}:\n    version: ${version}\n    source: remote-official\n`;

function writeTree(dir: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeProjectFile(p, text);
  }
}

describe('official copies in an extending project follow the newer-version rule', () => {
  const extMain = EXTENDS_BASE;

  it('a stale official auth-provider in the base does not replace the newer built-in', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-extends-')));
    try {
      writeTree(dir, {
        'base/archcanvas/main.yaml': [
          'apiVersion: v1',
          'project: { name: Core }',
          'trustLevels: [low, high]',
          'nodes:',
          '  - { id: outer, type: zone/environment, trust: low, contains: [a] }',
          '  - { id: inner, type: zone/environment, trust: high, contains: [b] }',
          '  - { id: a, type: compute/service }',
          '  - { id: b, type: security/auth-provider }',
          'edges:',
          '  - { from: { node: a }, to: { node: b } }',
          '',
        ].join('\n'),
        'base/archcanvas/nodedefs/auth-provider.yaml': nodeDefYaml('security', 'auth-provider', '1.0.0', ['auth']),
        'base/archcanvas/registry.lock.yaml': lockOfficial('security/auth-provider', '1.0.0'),
        'ext/archcanvas/main.yaml': extMain,
      });
      const root = join(dir, 'ext');
      const c = await json(['crossings', '--root', root], tempGitHub(dir));
      expect(c.doc.result.crossings).toHaveLength(1);
      expect(c.doc.result.crossings[0]).toMatchObject({ enforced: true });
      const cat = await json(['catalog', '--root', root], tempGitHub(dir));
      const entry = cat.doc.result.types.find((t: any) => t.key === 'security/auth-provider');
      expect(entry.version).toBe('1.2.0');
      expect(entry.source).toBe('builtin');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['lower', '1.0.0', 'base', '2.0.0'],
    ['equal', '2.0.0', 'official', '2.0.0'],
    ['higher', '3.0.0', 'official', '3.0.0'],
  ])('own official copy %s than the base type', async (_n, ownVersion, source, wantVersion) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-extends-')));
    try {
      writeTree(dir, {
        'base/archcanvas/main.yaml': 'apiVersion: v1\nproject: { name: Core }\nnodes: []\n',
        'base/archcanvas/nodedefs/widget.yaml': nodeDefYaml('custom', 'widget', '2.0.0'),
        'ext/archcanvas/main.yaml': extMain,
        'ext/archcanvas/nodedefs/widget.yaml': nodeDefYaml('custom', 'widget', ownVersion),
        'ext/archcanvas/registry.lock.yaml': lockOfficial('custom/widget', ownVersion),
      });
      const cat = await json(['catalog', '--root', join(dir, 'ext')], tempGitHub(dir));
      const entry = cat.doc.result.types.find((t: any) => t.key === 'custom/widget');
      expect(entry).toMatchObject({ version: wantVersion, source });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
