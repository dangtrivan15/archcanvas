import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../../src-cli/run';
import type { FakeGitHub } from '../helpers/fakeGitHub';
import { cliIo, fixtureGitHub, folderGitHub, pinYaml } from '../helpers/fixturePins';

// Small projects that reproduce defects found by the final review, run through the real CLI.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Writes `files` (paths relative to `archcanvas/`) into a fresh project root. */
function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-regression-')));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, 'archcanvas', rel);
    mkdirSync(dirname(p), { recursive: true });
    writeProjectFile(p, text);
  }
  return root;
}

async function cli(argv: string[], cwd = tmpdir(), github: FakeGitHub = fixtureGitHub()) {
  const io = cliIo(cwd, github);
  const code = await run(argv, io);
  return { code, out: io.out.join(''), err: io.err.join('') };
}

async function json(argv: string[], github?: FakeGitHub) {
  const r = await cli([...argv, '--json'], undefined, github);
  return { code: r.code, doc: JSON.parse(r.out) };
}

type Finding = { id: string; severity: string; message: string; file?: string; address?: string};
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
    for (const address of ['orders-db:pg', 'users-db:pg2']) {
      const { code, doc } = await json(['placement', address, '--root', root]);
      expect(code).toBe(0);
      expect(doc.result).toEqual({ address, via: 'unplaced' });
    }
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
    expect(files).toEqual(['archcanvas/a.yaml', 'archcanvas/b.yaml']);
  });
});

describe('a canvas that fails to load does not cascade', () => {
  it('one unparseable subsystem gives one finding about it', async () => {
    // The subsystem's ref node sits in a lower-trust zone than api. Without the
    // failed-canvas guard, svc -> api would be an unenforced up crossing.
    const root = project({
      'main.yaml': [
        'project: { name: P }',
        'trustLevels: [low, high]',
        'nodes:',
        '  - id: api',
        '    type: compute/service',
        '    args: { language: Go }',
        '  - id: svc',
        '    ref: svc.yaml',
        '  - { id: high, type: zone/network, trust: high, contains: [api] }',
        '  - { id: low, type: zone/network, trust: low, contains: [svc] }',
        'edges:',
        '  - from: { node: api }',
        '    to: { node: "@svc/worker" }',
        '  - from: { node: svc }',
        '    to: { node: api }',
        '',
      ].join('\n'),
      'svc.yaml': 'nodes:\n  - id: worker\n    type: compute/worker\n  bad: [\n',
    });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    // Everything else is a design hint about main:api, which is unrelated to the broken file.
    const related = findingsOf(doc).filter((f) => f.address !== 'main:api');
    expect(related.map((f) => [f.id, f.file])).toEqual([['file-unparseable', 'archcanvas/svc.yaml']]);
  });
});

describe('acceptsFrom denies every zone it does not list', () => {
  const NODES =
    '  - id: web\n    type: compute/service\n    args: { language: Go }\n' +
    '  - id: worker\n    type: compute/worker\n' +
    '  - id: db\n    type: data/database\n    args: { engine: PostgreSQL }\n' +
    '  - { id: web-zone, type: zone/namespace, contains: [web] }\n' +
    '  - { id: worker-zone, type: zone/namespace, contains: [worker] }\n' +
    '  - { id: db-zone, type: zone/namespace, acceptsFrom: [web-zone], contains: [db] }\n';
  const EDGES = 'edges:\n  - from: { node: web }\n    to: { node: db }\n  - from: { node: worker }\n    to: { node: db }\n';

  it.each([
    ['without trust levels', 'project: { name: P8 }\nnodes:\n' + NODES],
    [
      'inside one trust zone',
      'project: { name: P8 }\ntrustLevels: [platform]\nnodes:\n' +
        NODES +
        '  - { id: platform, type: zone/cluster, trust: platform, contains: [web-zone, worker-zone, db-zone] }\n',
    ],
  ])('%s: worker -> db is violated and the rule is unenforced', async (_name, head) => {
    const root = project({ 'main.yaml': head + EDGES });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    const access = findingsOf(doc).filter((f) => f.id.startsWith('access-rule-'));
    expect(access.map((f) => [f.id, f.severity, f.address])).toEqual([
      ['access-rule-violated', 'error', 'main:worker'],
      ['access-rule-unenforced', 'warning', 'main:db-zone'],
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

/** Writes `files` (paths relative to a fresh folder) for projects that extend one another; returns the folder. */
function projects(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-regression-')));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeProjectFile(p, text);
  }
  return root;
}

const BASE_WITH_SUBSYSTEM = {
  'base/archcanvas/main.yaml': 'apiVersion: v1\nproject: { name: Base }\nnodes:\n  - { id: svc, ref: svc.yaml, codeRefs: [src/svc.ts] }\n',
  'base/archcanvas/svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\nnodes:\n  - { id: api, type: compute/service }\n',
};
/** `extends: app`, pinned to the folder `base` of a projects() folder served as the repository fixtures/temp. */
const EXTENDS_APP = `apiVersion: v1\nextends: app\nprojects: { app: ${pinYaml('temp', 'base')} }\n`;

describe("a ref node's codeRefs and notes are lists", () => {
  it('{ append } on a ref node in a main.yaml without extends makes the project unloadable, naming the file', async () => {
    const root = project({
      'main.yaml': 'apiVersion: v1\nproject: { name: P }\nnodes:\n  - id: svc\n    ref: svc.yaml\n    codeRefs: { append: [src/a.ts] }\n',
      'svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\n',
    });
    const r = await cli(['validate', '--root', root, '--json']);
    expect(r.code).toBe(2);
    const doc = JSON.parse(r.out);
    expect(doc.error.code).toBe('project-unloadable');
    expect(doc.error.message).toContain('archcanvas/main.yaml');
  });

  it('{ append } on a ref node in a subsystem of a project without extends is file-invalid on that file', async () => {
    const root = project({
      'main.yaml': 'apiVersion: v1\nproject: { name: P }\nnodes:\n  - { id: svc, ref: svc.yaml }\n',
      'svc.yaml': 'apiVersion: v1\nid: svc\ntype: compute/service\nnodes:\n  - id: db\n    ref: db.yaml\n    notes: { append: [{ author: a, content: c }] }\n',
      'db.yaml': 'apiVersion: v1\nid: db\ntype: data/database\n',
    });
    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    expect(findingsOf(doc).filter((f) => f.id === 'file-invalid').map((f) => f.file)).toEqual(['archcanvas/svc.yaml']);
  });

  it('{ append } on a ref node inside a subsystem an extending project adds is file-invalid on that file', async () => {
    const root = projects({
      ...BASE_WITH_SUBSYSTEM,
      'ext/archcanvas/main.yaml': `${EXTENDS_APP}nodes:\n  - { id: extra, ref: extra.yaml, add: true }\n`,
      'ext/archcanvas/extra.yaml':
        'apiVersion: v1\nid: extra\ntype: compute/service\nnodes:\n  - id: inner\n    ref: inner.yaml\n    codeRefs: { append: [src/a.ts] }\n',
      'ext/archcanvas/inner.yaml': 'apiVersion: v1\nid: inner\ntype: compute/service\n',
    });
    const { code, doc } = await json(['validate', '--root', join(root, 'ext')], folderGitHub({ temp: root }));
    expect(code).toBe(1);
    expect(findingsOf(doc).filter((f) => f.id === 'file-invalid').map((f) => f.file)).toEqual(['archcanvas/extra.yaml']);
  });

  it('{ append } on a base ref node in a patch adds to its codeRefs', async () => {
    const root = projects({
      ...BASE_WITH_SUBSYSTEM,
      'ext/archcanvas/main.yaml': `${EXTENDS_APP}nodes:\n  - id: svc\n    codeRefs: { append: [src/ext.ts] }\n`,
    });
    const { code, doc } = await json(['resolve', '--root', join(root, 'ext')], folderGitHub({ temp: root }));
    expect(code).toBe(0);
    expect(doc.result.content.nodes.find((n: { id: string }) => n.id === 'svc').codeRefs).toEqual(['src/svc.ts', 'src/ext.ts']);
  });
});

describe('contract polish', () => {
  it('a multi-line nodedef parse error is reported on one line', async () => {
    const root = project({
      'main.yaml': 'project: { name: P }\nnodes: []\n',
      'nodedefs/broken.yaml': 'kind: NodeDef\napiVersion: v1\nmetadata:\n  name: x\n  bad: [\n',
    });
    const { doc } = await json(['validate', '--root', root]);
    const f = findingsOf(doc).find((x) => x.file === 'archcanvas/nodedefs/broken.yaml');
    expect(f?.id).toBe('file-unparseable');
    expect(f?.message).toMatch(/^Invalid YAML: /);
    expect(f?.message).not.toContain('\n');
  });

});

describe('symbolic links in a project are never followed', () => {
  const SECRET = 'db_password: hunter2-SECRET\n';
  function outsideFile(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-outside-')));
    dirs.push(dir);
    writeProjectFile(join(dir, 'secret.yaml'), SECRET);
    return join(dir, 'secret.yaml');
  }
  const ORDERS = 'project: { name: P }\nnodes:\n  - id: orders\n    ref: orders.yaml\n';

  it('a subsystem file linked to outside: resolve prints nothing from it; validate names the link', async () => {
    const root = project({ 'main.yaml': ORDERS });
    symlinkSync(outsideFile(), join(root, 'archcanvas', 'orders.yaml'));

    const resolved = await cli(['resolve', '--canvas', 'orders', '--root', root]);
    expect(resolved.out + resolved.err).not.toContain('hunter2');

    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    expect(findingsOf(doc)).toContainEqual(expect.objectContaining({
      id: 'ref-load-failed',
      severity: 'error',
      message: "Failed to load ref 'orders.yaml': archcanvas/orders.yaml is a symbolic link, which ArchCanvas does not follow",
    }));
    expect(findingsOf(doc)).toContainEqual(expect.objectContaining({
      id: 'symlink-ignored', severity: 'warning', file: 'archcanvas/orders.yaml',
    }));
    expect(JSON.stringify(doc)).not.toContain('hunter2');
  });

  it('a subsystem file linked inside the project counts as missing too, as in the app', async () => {
    const root = project({
      'main.yaml': ORDERS,
      'real-orders.yaml': 'nodes:\n  - id: pg\n    type: data/database\n',
    });
    symlinkSync('real-orders.yaml', join(root, 'archcanvas', 'orders.yaml'));

    const { code, doc } = await json(['validate', '--root', root]);
    expect(code).toBe(1);
    const found = findingsOf(doc).map((f) => [f.id, f.file]);
    expect(found).toContainEqual(['ref-load-failed', 'archcanvas/main.yaml']);
    expect(found).toContainEqual(['symlink-ignored', 'archcanvas/orders.yaml']);
    expect(found).toContainEqual(['file-unreferenced', 'archcanvas/real-orders.yaml']);

    const resolved = await json(['resolve', '--canvas', 'orders', '--root', root]);
    expect(JSON.stringify(resolved.doc)).not.toContain('"pg"');
  });

  it('a linked main.yaml: the project is unloadable, the error names the link, nothing from it is printed', async () => {
    const root = project({});
    mkdirSync(join(root, 'archcanvas'));
    symlinkSync(outsideFile(), join(root, 'archcanvas', 'main.yaml'));
    const r = await cli(['resolve', '--root', root]);
    expect(r.code).toBe(2);
    expect(r.out + r.err).toContain('Cannot read archcanvas/main.yaml: archcanvas/main.yaml is a symbolic link, which ArchCanvas does not follow');
    expect(r.out + r.err).not.toContain('hunter2');
  });

  it('a linked archcanvas folder: the project is unloadable and the error names the folder', async () => {
    const real = project({ 'main.yaml': 'project: { name: Shared }\nnodes: []\n' });
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-regression-')));
    dirs.push(root);
    symlinkSync(join(real, 'archcanvas'), join(root, 'archcanvas'));
    const r = await cli(['validate', '--root', root]);
    expect(r.code).toBe(2);
    expect(r.out + r.err).toContain('Cannot read archcanvas/main.yaml: archcanvas is a symbolic link, which ArchCanvas does not follow');
  });
});
