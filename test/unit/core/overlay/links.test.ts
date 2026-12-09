import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { loadProject } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { PinError, parsePin } from '@/storage/pins/pin';
import { checkLinks, type LinkCheckOptions } from '@/core/overlay/links';
import { stringify } from 'yaml';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);
const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'compute/service', ...extra });
const link = (project: string, n: string) => ({ link: { project, node: n } });

const SELF_FS = new InMemoryFileSystem('down') as FileSystem;

const PROJECTS = {
  core: { path: '../core' },
  old: { path: '../old' },
  broken: { path: '../broken' },
  gone: { path: '../gone' },
};

const REV = 'a'.repeat(40);
const PIN = { git: 'https://github.com/acme/core', rev: REV, path: 'services/core' };

async function indexOf(main: Record<string, unknown>, extra: Record<string, Record<string, unknown>> = {}) {
  const fs = new InMemoryFileSystem();
  fs.seed({
    '.archcanvas/main.yaml': y({ project: { name: 'Down' }, ...main }),
    ...Object.fromEntries(Object.entries(extra).map(([p, d]) => [`.archcanvas/${p}`, y(d)])),
  });
  return buildProjectIndex(await loadProject(fs));
}

function linked(files: Record<string, string>) {
  const reads: string[] = [];
  const opened: { name: string; entry: unknown; from: FileSystem }[] = [];
  const openProject: NonNullable<LinkCheckOptions['openProject']> = async (p) => {
    opened.push(p);
    const files_ = files[p.name];
    if (files_ === undefined) throw new Error('no project found there');
    const fs = new InMemoryFileSystem();
    if (files_ !== '') fs.seed({ '.archcanvas/main.yaml': files_ });
    const orig = fs.readFile.bind(fs);
    fs.readFile = async (path: string) => {
      reads.push(`${p.name}:${path}`);
      return orig(path);
    };
    return fs as FileSystem;
  };
  return { openProject, reads, opened };
}

const CORE = y({ project: { name: 'Core' }, nodes: [node('worker')] });
const OLD = 'apiVersion: v9\nproject: { name: Old }\nnodes: []\n';
const FILES = { core: CORE, old: OLD, broken: 'nodes: [: :', gone: '' };

const opts = (openProject: LinkCheckOptions['openProject'], over: Partial<LinkCheckOptions> = {}): LinkCheckOptions => ({
  openProject,
  chain: [{ name: 'self', fs: SELF_FS }],
  requireProjects: false,
  ...over,
});

describe('checkLinks', () => {
  it.each([
    ['ok', 'core', 'worker', 'ok', undefined, undefined],
    ['undeclared', 'nope', 'worker', 'link-project-undeclared', 'link-project-undeclared', 'error'],
    ['unreachable (no main.yaml)', 'gone', 'worker', 'link-project-unreachable', 'link-project-unreachable', 'info'],
    ['unsupported version', 'old', 'worker', 'link-project-unsupported-version', 'link-project-unsupported-version', 'warning'],
    ['target missing', 'core', 'nope', 'link-target-missing', 'link-target-missing', 'error'],
  ])('%s', async (_n, project, target, status, ruleId, severity) => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('stand', link(project, target))] });
    const { links, findings } = await checkLinks(index, opts(linked(FILES).openProject));
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ address: 'main:stand', project, node: target, status });
    if (!ruleId) {
      expect(findings).toEqual([]);
    } else {
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({
        ruleId,
        severity,
        source: 'integrity',
        address: 'main:stand',
        file: '.archcanvas/main.yaml',
      });
    }
  });

  it('requireProjects escalates unreachable and unsupported-version to error', async () => {
    const index = await indexOf({
      projects: PROJECTS,
      nodes: [node('a', link('gone', 'x')), node('b', link('old', 'x'))],
    });
    const { findings } = await checkLinks(index, opts(linked(FILES).openProject, { requireProjects: true }));
    expect(findings.map((f) => [f.ruleId, f.severity])).toEqual([
      ['link-project-unreachable', 'error'],
      ['link-project-unsupported-version', 'error'],
    ]);
  });

  it('source is the described pin when the entry parses, and absent when it does not', async () => {
    const index = await indexOf({
      projects: { ...PROJECTS, pinned: PIN },
      nodes: [node('a', link('pinned', 'worker')), node('b', link('core', 'worker'))],
    });
    const { links } = await checkLinks(index, opts(linked({ ...FILES, pinned: CORE }).openProject));
    expect(links.map((r) => [r.status, r.source])).toEqual([
      ['ok', `https://github.com/acme/core@${REV.slice(0, 7)}/services/core`],
      ['ok', undefined],
    ]);
    const unchecked = await checkLinks(index, opts(null));
    expect(unchecked.links.map((r) => [r.status, r.source])).toEqual([
      ['unchecked', `https://github.com/acme/core@${REV.slice(0, 7)}/services/core`],
      ['unchecked', undefined],
    ]);
  });

  it.each([
    [
      'an old path: entry',
      { path: '../core' },
      'projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).',
    ],
    [
      'an entry without rev',
      { git: 'https://github.com/acme/core' },
      "projects.core has no rev yet: run 'archcanvas update core', or use Update in the app",
    ],
  ])('a malformed link entry is link-project-invalid (error): %s', async (_n, entry, message) => {
    const index = await indexOf({ projects: { core: entry }, nodes: [node('a', link('core', 'worker'))] });
    const pinsOnly: LinkCheckOptions['openProject'] = async ({ name, entry: e }) => {
      parsePin(name, e);
      throw new Error('the entry parsed');
    };
    for (const requireProjects of [false, true]) {
      const { links, findings } = await checkLinks(index, opts(pinsOnly, { requireProjects }));
      expect(links).toEqual([{ address: 'main:a', project: 'core', node: 'worker', status: 'link-project-invalid' }]);
      expect(findings.map((f) => [f.ruleId, f.severity, f.message])).toEqual([
        ['link-project-invalid', 'error', `main:a links to project 'core', whose projects: entry is invalid: ${message}`],
      ]);
    }
  });

  it('a numeric rev is link-project-invalid (error), and the other links are still checked', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': stringify({
        project: { name: 'Down' },
        projects: { core: { git: 'https://github.com/acme/core', rev: 1234567 }, up: { path: '../core' } },
        nodes: [
          node('a', link('core', 'worker')),
          node('b', link('nope', 'x')),
          node('c', link('up', 'nope')),
          node('d', link('up', 'worker')),
        ],
      }),
    });
    const index = buildProjectIndex(await loadProject(fs));
    const l = linked({ up: CORE });
    const openProject: LinkCheckOptions['openProject'] = async (p) => {
      if (p.name === 'core') parsePin(p.name, p.entry);
      return l.openProject(p);
    };
    const { links, findings } = await checkLinks(index, opts(openProject));
    expect(links.map((r) => [r.address, r.status])).toEqual([
      ['main:a', 'link-project-invalid'],
      ['main:b', 'link-project-undeclared'],
      ['main:c', 'link-target-missing'],
      ['main:d', 'ok'],
    ]);
    expect(findings.map((f) => [f.ruleId, f.severity, f.message])).toEqual([
      [
        'link-project-invalid',
        'error',
        "main:a links to project 'core', whose projects: entry is invalid: projects.core: rev must be a full 40-character commit id",
      ],
      ['link-project-undeclared', 'error', "main:b links to project 'nope', which is not declared under projects:"],
      ['link-target-missing', 'error', "main:c links to 'nope' in project 'up', which has no such top-level node"],
    ]);
  });

  it('an unreachable linked project is info, error with requireProjects', async () => {
    const index = await indexOf({ projects: { core: PIN }, nodes: [node('a', link('core', 'worker'))] });
    const reason = 'projects.core: could not reach GitHub (offline); check the connection and try again';
    const offline: LinkCheckOptions['openProject'] = async () => {
      throw new PinError('network', reason);
    };
    const source = `https://github.com/acme/core@${REV.slice(0, 7)}/services/core`;
    for (const [requireProjects, severity] of [
      [false, 'info'],
      [true, 'error'],
    ] as const) {
      const { links, findings } = await checkLinks(index, opts(offline, { requireProjects }));
      expect(links).toEqual([{ address: 'main:a', project: 'core', node: 'worker', status: 'link-project-unreachable', source }]);
      expect(findings.map((f) => [f.ruleId, f.severity, f.message])).toEqual([
        ['link-project-unreachable', severity, `main:a links to project 'core' (${source}), which could not be opened: ${reason}`],
      ]);
    }
  });

  it('two links into one project read main.yaml once', async () => {
    const index = await indexOf({
      projects: PROJECTS,
      nodes: [node('a', link('core', 'worker')), node('b', link('core', 'nope'))],
    });
    const l = linked(FILES);
    const { links } = await checkLinks(index, opts(l.openProject));
    expect(links.map((r) => r.status)).toEqual(['ok', 'link-target-missing']);
    expect(l.reads).toEqual(['core:.archcanvas/main.yaml']);
    expect(l.opened).toHaveLength(1);
  });

  it('openProject null → every link unchecked, no findings', async () => {
    const index = await indexOf({
      projects: PROJECTS,
      nodes: [node('a', link('core', 'worker')), node('b', link('gone', 'x'))],
    });
    const { links, findings } = await checkLinks(index, opts(null));
    expect(links.map((r) => r.status)).toEqual(['unchecked', 'unchecked']);
    expect(findings).toEqual([]);
  });

  it('an undeclared link is still an error when openProject is null', async () => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('a', link('nope', 'x'))] });
    const { links, findings } = await checkLinks(index, opts(null));
    expect(links[0].status).toBe('link-project-undeclared');
    expect(findings).toHaveLength(1);
  });

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'a link to an undeclared project named %s is undeclared, not unreachable',
    async (name) => {
      const index = await indexOf({ projects: PROJECTS, nodes: [node('a', link(name, 'x'))] });
      const { opened, openProject } = linked(FILES);
      const { links, findings } = await checkLinks(index, opts(openProject));
      expect(links.map((r) => r.status)).toEqual(['link-project-undeclared']);
      expect(findings.map((f) => [f.ruleId, f.severity])).toEqual([['link-project-undeclared', 'error']]);
      expect(opened).toEqual([]);
    },
  );

  it('unsupported-version names the source when the entry parses', async () => {
    const index = await indexOf({ projects: { old: PIN }, nodes: [node('a', link('old', 'worker'))] });
    const { findings } = await checkLinks(index, opts(linked(FILES).openProject));
    expect(findings[0].ruleId).toBe('link-project-unsupported-version');
    expect(findings[0].message).toMatch(
      new RegExp(`^main:a links to project 'old' \\(https://github\\.com/acme/core@${REV.slice(0, 7)}/services/core\\): `),
    );
  });

  it('a link on a subsystem node', async () => {
    const index = await indexOf(
      { projects: PROJECTS, nodes: [{ id: 'sub', ref: 'sub.yaml' }] },
      { 'sub.yaml': { nodes: [node('inner', link('core', 'worker'))] } },
    );
    const { links, findings } = await checkLinks(index, opts(linked(FILES).openProject));
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ address: 'sub:inner', status: 'ok' });
    expect(findings).toEqual([]);
  });

  it("a linked main.yaml that's unparseable → unreachable, with the reason in the message", async () => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('a', link('broken', 'x'))] });
    const { links, findings } = await checkLinks(index, opts(linked(FILES).openProject));
    expect(links[0].status).toBe('link-project-unreachable');
    expect(findings[0].ruleId).toBe('link-project-unreachable');
    expect(findings[0].message).toMatch(/Invalid YAML|unparseable|invalid/i);
  });

  it('an opener that throws makes that project unreachable and other links are still checked', async () => {
    const index = await indexOf({
      projects: PROJECTS,
      nodes: [node('a', link('broken', 'x')), node('b', link('broken', 'y')), node('c', link('core', 'worker'))],
    });
    const l = linked(FILES);
    let calls = 0;
    const openProject: NonNullable<LinkCheckOptions['openProject']> = async (p) => {
      if (p.name === 'broken') {
        calls++;
        throw new Error('ENOENT: no such directory');
      }
      return l.openProject(p);
    };
    const { links, findings } = await checkLinks(index, opts(openProject));
    expect(links.map((r) => [r.address, r.status])).toEqual([
      ['main:a', 'link-project-unreachable'],
      ['main:b', 'link-project-unreachable'],
      ['main:c', 'ok'],
    ]);
    expect(findings).toHaveLength(2);
    expect(findings[0].message).toBe("main:a links to project 'broken', which could not be opened: ENOENT: no such directory");
    expect(calls).toBe(1);
  });

  it('sorts results by address', async () => {
    const index = await indexOf({
      projects: PROJECTS,
      nodes: [node('z', link('core', 'worker')), node('a', link('core', 'worker'))],
    });
    const { links } = await checkLinks(index, opts(linked(FILES).openProject));
    expect(links.map((r) => r.address)).toEqual(['main:a', 'main:z']);
  });
});

describe('checkLinks — extending targets and chains', () => {
  const LINKED = path.resolve(__dirname, '../../../fixtures/format-v1/linked');
  const disk: ProjectOpener = async ({ entry, from }) => {
    const dir = path.resolve(from.getPath() ?? path.join(LINKED, 'downstream'), (entry as { path: string }).path);
    if (!existsSync(path.join(dir, '.archcanvas', 'main.yaml'))) throw new Error('no project found there');
    return new NodeFileSystem(dir);
  };
  const PROJ = { 'upstream-ext': { path: '../upstream-ext' }, orphan: { path: '../orphan' } };
  const orphanMain = 'apiVersion: v1\nextends: nowhere\nprojects:\n  nowhere:\n    path: ../nowhere\n';
  const open: ProjectOpener = async (p) =>
    p.name === 'orphan' ? (() => { const f = new InMemoryFileSystem('orphan'); f.seed({ '.archcanvas/main.yaml': orphanMain }); return f as FileSystem; })() : disk(p);

  it.each([
    ['an own top-level node', 'extra', 'ok'],
    ['an inherited node', 'worker', 'ok'],
    ['a missing node', 'nope', 'link-target-missing'],
  ])('upstream-ext: %s', async (_n, target, status) => {
    const index = await indexOf({ projects: PROJ, nodes: [node('stand', link('upstream-ext', target))] });
    const { links } = await checkLinks(index, opts(open));
    expect(links[0].status).toBe(status);
  });

  it('an unreachable base of the target maps to link-project-unreachable with the reason', async () => {
    const index = await indexOf({ projects: PROJ, nodes: [node('stand', link('orphan', 'x'))] });
    const { links, findings } = await checkLinks(index, opts(open));
    expect(links[0].status).toBe('link-project-unreachable');
    expect(findings[0].message).toMatch(/Base project 'nowhere'/);
  });

  it('anchors a link declared by a base project to that base, and passes its fs as from', async () => {
    const mk = (files: Record<string, string>, name: string) => {
      const f = new InMemoryFileSystem(name);
      f.seed(files);
      return f as FileSystem;
    };
    const baseFs = mk({ '.archcanvas/main.yaml': y({ project: { name: 'B' }, projects: { core: { path: '../core' } }, nodes: [] }) }, 'b');
    const selfFs = mk({ '.archcanvas/main.yaml': 'apiVersion: v1\nextends: b\nprojects:\n  b:\n    path: ../b\n' }, 's');
    const l = linked(FILES);
    const index = await indexOf({ projects: PROJECTS, nodes: [node('stand', link('core', 'worker'))] });
    const { links } = await checkLinks(
      index,
      opts(l.openProject, {
        chain: [
          { name: 'b', fs: baseFs },
          { name: 'self', fs: selfFs },
        ],
      }),
    );
    expect(links[0].status).toBe('ok');
    expect(l.opened[0].from).toBe(baseFs);
    expect(l.opened[0].entry).toEqual({ path: '../core' });
  });

  it('uses the whole entry of the innermost declarer, never a merge', async () => {
    const mk = (files: Record<string, string>, name: string) => {
      const f = new InMemoryFileSystem(name);
      f.seed(files);
      return f as FileSystem;
    };
    const baseEntry = { git: 'https://github.com/acme/platform', path: 'services/core' };
    const selfEntry = { git: 'https://github.com/acme/core', rev: REV };
    const baseFs = mk({ '.archcanvas/main.yaml': y({ project: { name: 'B' }, projects: { core: baseEntry }, nodes: [] }) }, 'b');
    const selfFs = mk(
      { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'b', projects: { b: { path: '../b' }, core: selfEntry } }) },
      's',
    );
    const l = linked(FILES);
    // The resolved root merges the two entries field by field.
    const index = await indexOf({ projects: { core: { ...baseEntry, ...selfEntry } }, nodes: [node('stand', link('core', 'worker'))] });
    const { links } = await checkLinks(
      index,
      opts(l.openProject, {
        chain: [
          { name: 'b', fs: baseFs },
          { name: 'self', fs: selfFs },
        ],
      }),
    );
    expect(l.opened).toHaveLength(1);
    expect(l.opened[0].entry).toEqual(selfEntry);
    expect(l.opened[0].from).toBe(selfFs);
    expect(links[0]).toMatchObject({ status: 'ok', source: `https://github.com/acme/core@${REV.slice(0, 7)}` });
  });
});
