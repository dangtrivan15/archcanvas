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
import { checkLinks, type LinkCheckOptions } from '@/core/overlay/links';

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
  const opened: { name: string; declaredPath: string; override?: string; from: FileSystem }[] = [];
  const openProject: NonNullable<LinkCheckOptions['openProject']> = async (p) => {
    opened.push(p);
    const files_ = files[p.name];
    if (files_ === undefined) return null;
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
  overrides: new Map(),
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

  it('an override is passed to openProject', async () => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('stand', link('core', 'worker'))] });
    const l = linked(FILES);
    const { links } = await checkLinks(index, opts(l.openProject, { overrides: new Map([['core', '/ci/core']]) }));
    expect(l.opened).toEqual([{ name: 'core', declaredPath: '../core', override: '/ci/core', from: SELF_FS }]);
    expect(links[0].resolvedPath).toBe('/ci/core');
  });

  it('resolvedPath is the declared path without an override', async () => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('stand', link('core', 'worker'))] });
    const { links } = await checkLinks(index, opts(linked(FILES).openProject));
    expect(links[0].resolvedPath).toBe('../core');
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

  it('an override for a project not declared under projects: is link-override-unused', async () => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('a', link('core', 'worker'))] });
    const { openProject } = linked(FILES);
    const overrides = new Map([['zeta', '/z'], ['core', '/c'], ['alpha', '/a']]);
    const { findings } = await checkLinks(index, opts(openProject, { overrides }));
    const unused = findings.filter((f) => f.ruleId === 'link-override-unused');
    expect(unused.map((f) => f.severity)).toEqual(['warning', 'warning']);
    expect(unused.map((f) => f.message)).toEqual([
      "--project alpha=/a names no project declared under projects: in main.yaml, so it is ignored",
      "--project zeta=/z names no project declared under projects: in main.yaml, so it is ignored",
    ]);
  });

  it('openProject returning null → unreachable', async () => {
    const index = await indexOf({ projects: PROJECTS, nodes: [node('a', link('core', 'worker'))] });
    const { links } = await checkLinks(index, opts(async () => null));
    expect(links[0].status).toBe('link-project-unreachable');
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
    expect(findings[0].message).toContain('ENOENT: no such directory');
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
  const disk: ProjectOpener = async ({ declaredPath, from }) => {
    const dir = path.resolve(from.getPath() ?? path.join(LINKED, 'downstream'), declaredPath);
    return existsSync(path.join(dir, '.archcanvas', 'main.yaml')) ? new NodeFileSystem(dir) : null;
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
  });
});
