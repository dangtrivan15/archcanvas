import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';

// Small projects that reproduce defects found by the final review, run through the real CLI.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Writes `files` (paths relative to `.archcanvas/`) into a fresh project root. */
function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-regression-')));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, '.archcanvas', rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  return root;
}

async function cli(argv: string[], cwd = tmpdir()) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

async function json(argv: string[]) {
  const r = await cli([...argv, '--json']);
  return { code: r.code, doc: JSON.parse(r.out) };
}

type Finding = { id: string; severity: string; message: string; file?: string; address?: string; deployment?: string };
const findingsOf = (doc: { result: { findings: Finding[] } }) => doc.result.findings;

describe('canvases are indexed by file', () => {
  const TWO_PARENTS = {
    'main.yaml': 'project: { name: P }\nnodes:\n  - id: orders\n    ref: orders.yaml\n  - id: users\n    ref: users.yaml\n',
    'orders.yaml': 'nodes:\n  - id: db\n    ref: orders-db.yaml\n',
    'users.yaml': 'nodes:\n  - id: db\n    ref: users-db.yaml\n',
    'orders-db.yaml': 'nodes:\n  - id: pg\n    type: data/database\n    codeRefs: [does/not/exist]\n',
    'users-db.yaml': 'nodes:\n  - id: pg2\n    type: data/database\n    codeRefs: [also/missing]\n',
  };

  it('validates both canvases behind same-named ref nodes', async () => {
    const root = project(TWO_PARENTS);
    const { doc } = await json(['validate', '--root', root]);
    const coderefs = findingsOf(doc)
      .filter((f) => f.id === 'coderef-missing')
      .map((f) => f.address)
      .sort();
    expect(coderefs).toEqual(['orders-db:pg', 'users-db:pg2']);
  });

  it('placement finds a node behind the overwritten ref-node id', async () => {
    const root = project(TWO_PARENTS);
    const { code, doc } = await json(['placement', 'orders-db:pg', '--root', root]);
    expect(code).toBe(0);
    expect(doc.result.address).toBe('orders-db:pg');
  });

  it('a valid @ref/node edge through the second parent of a diamond is clean', async () => {
    const root = project({
      'main.yaml': 'project: { name: P }\nnodes:\n  - id: a\n    ref: a.yaml\n  - id: b\n    ref: b.yaml\n',
      'a.yaml': 'nodes:\n  - id: s1\n    ref: shared.yaml\n',
      'b.yaml':
        'nodes:\n  - id: s2\n    ref: shared.yaml\n  - id: client\n    type: compute/worker\n' +
        'edges:\n  - from: { node: client }\n    to: { node: "@s2/w" }\n',
      'shared.yaml': 'nodes:\n  - id: w\n    type: compute/worker\n',
    });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(findingsOf(doc).filter((f) => f.severity === 'error')).toEqual([]);
    expect(code).toBe(0);
  });
});

describe('findings are deduped by file and edge', () => {
  it('two files with conflict markers give two findings', async () => {
    const marked = 'nodes:\n<<<<<<< HEAD\n  - id: x\n    type: compute/service\n=======\n  - id: y\n    type: compute/service\n>>>>>>> other\n';
    const root = project({
      'main.yaml': 'project: { name: P }\nnodes:\n  - id: a\n    ref: a.yaml\n  - id: b\n    ref: b.yaml\n',
      'a.yaml': marked,
      'b.yaml': marked,
    });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    const files = findingsOf(doc)
      .filter((f) => f.id === 'file-unparseable')
      .map((f) => f.file)
      .sort();
    expect(files).toEqual(['.archcanvas/a.yaml', '.archcanvas/b.yaml']);
  });
});

describe('a canvas that fails to load does not cascade', () => {
  it('one unparseable subsystem gives one finding about it', async () => {
    const root = project({
      'main.yaml':
        'project: { name: P }\nnodes:\n  - id: api\n    type: compute/service\n    args: { language: Go }\n' +
        '  - id: svc\n    ref: svc.yaml\nedges:\n  - from: { node: api }\n    to: { node: "@svc/worker" }\n',
      'svc.yaml': 'nodes:\n  - id: worker\n    type: compute/worker\n  bad: [\n',
      'deployments/cluster.yaml': [
        'kind: Deployment',
        'apiVersion: v1',
        'trustLevels: [low, high]',
        'zones:',
        '  - id: high',
        '    trust: high',
        '    place: [main:api]',
        '  - id: low',
        '    trust: low',
        '    place: [svc:worker, svc]',
        'crossings:',
        '  - edge: { from: main:api, to: svc:worker }',
        '    enforcedBy: [{ kind: mtls }]',
        '',
      ].join('\n'),
    });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    // Everything else is a design hint about main:api, which is unrelated to the broken file.
    const related = findingsOf(doc).filter((f) => f.address !== 'main:api');
    expect(related.map((f) => [f.id, f.file])).toEqual([['file-unparseable', '.archcanvas/svc.yaml']]);
  });
});

describe('acceptsFrom denies every zone it does not list', () => {
  const MAIN =
    'project: { name: P8 }\nnodes:\n' +
    '  - id: web\n    type: compute/service\n    args: { language: Go }\n' +
    '  - id: worker\n    type: compute/worker\n' +
    '  - id: db\n    type: data/database\n    args: { engine: PostgreSQL }\n' +
    'edges:\n  - from: { node: web }\n    to: { node: db }\n  - from: { node: worker }\n    to: { node: db }\n';

  it.each([
    [
      'without trust levels',
      'kind: Deployment\napiVersion: v1\nzones:\n' +
        '  - { id: web-zone, place: [main:web] }\n  - { id: worker-zone, place: [main:worker] }\n' +
        '  - { id: db-zone, acceptsFrom: [web-zone], place: [main:db] }\n',
    ],
    [
      'inside one trust zone',
      'kind: Deployment\napiVersion: v1\ntrustLevels: [platform]\nzones:\n  - id: platform\n    trust: platform\n    zones:\n' +
        '      - { id: web-zone, place: [main:web] }\n      - { id: worker-zone, place: [main:worker] }\n' +
        '      - { id: db-zone, acceptsFrom: [web-zone], place: [main:db] }\n',
    ],
  ])('%s: worker -> db is violated and the rule is unenforced', async (_n, deployment) => {
    const root = project({ 'main.yaml': MAIN, 'deployments/d.yaml': deployment });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    const access = findingsOf(doc).filter((f) => f.id.startsWith('access-rule-'));
    expect(access.map((f) => [f.id, f.severity, f.address])).toEqual([
      ['access-rule-violated', 'error', 'main:worker'],
      ['access-rule-unenforced', 'warning', undefined],
    ]);
  });
});

describe('declared projects are own keys only', () => {
  it('a link to a project named constructor is link-project-undeclared', async () => {
    const root = project({
      'main.yaml':
        'project: { name: P }\nnodes:\n  - id: stand-in\n    type: compute/worker\n    link: { project: constructor, node: worker }\n',
    });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    const links = findingsOf(doc).filter((f) => f.id.startsWith('link-'));
    expect(links.map((f) => [f.id, f.severity, f.address])).toEqual([['link-project-undeclared', 'error', 'main:stand-in']]);
  });
});

describe('contract polish', () => {
  it('a multi-line nodedef parse error is reported on one line', async () => {
    const root = project({
      'main.yaml': 'project: { name: P }\nnodes: []\n',
      'nodedefs/broken.yaml': 'kind: NodeDef\napiVersion: v1\nmetadata:\n  name: x\n  bad: [\n',
    });
    const { doc } = await json(['validate', '--root', root]);
    const f = findingsOf(doc).find((x) => x.file === '.archcanvas/nodedefs/broken.yaml');
    expect(f?.id).toBe('file-unparseable');
    expect(f?.message).toMatch(/^Invalid YAML: /);
    expect(f?.message).not.toContain('\n');
  });

  it('d.yaml and d.yml: the second is deployment-duplicate and only one deployment d is listed', async () => {
    const root = project({
      'main.yaml': 'project: { name: P }\nnodes: []\n',
      'deployments/d.yaml': 'kind: Deployment\napiVersion: v1\nzones:\n  - id: z\n',
      'deployments/d.yml': 'kind: Deployment\napiVersion: v1\nzones: []\n',
    });
    const v = await json(['validate', '--root', root]);
    expect(findingsOf(v.doc).filter((f) => f.id === 'deployment-duplicate').map((f) => [f.severity, f.file, f.deployment])).toEqual([
      ['error', '.archcanvas/deployments/d.yml', 'd'],
    ]);
    const d = await json(['deployments', '--root', root]);
    expect(d.doc.result.deployments.map((x: { file: string }) => x.file)).toEqual(['.archcanvas/deployments/d.yaml']);
  });

  it('an override for an undeclared project is link-override-unused', async () => {
    const root = project({ 'main.yaml': 'project: { name: P }\nnodes: []\n' });
    const { code, doc } = await json(['validate', '--root', root, '--project', 'nope=../nope']);
    expect(code).toBe(0);
    expect(findingsOf(doc).map((f) => [f.id, f.severity])).toContainEqual(['link-override-unused', 'warning']);
  });
});
