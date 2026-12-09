import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { loadProject, ProjectLoadError, ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { loadResolvedProject, type ProjectOpener, type ResolvedView } from '@/storage/extendsResolver';
import { PinError, parsePin } from '@/storage/pins/pin';
import { stringify } from 'yaml';

const FIXTURES = path.resolve(__dirname, '../../fixtures/format-v1');
const CHAIN = path.join(FIXTURES, 'extends-chain');

/** The `path:` of a `projects:` entry, as these fixtures write it. */
const pathOf = (entry: unknown) => (entry as { path: string }).path;

/** Mirrors the CLI opener: declared paths resolve from the declaring project. */
const diskOpener: ProjectOpener = async ({ entry, from }) => {
  const dir = path.resolve(from.getPath()!, pathOf(entry));
  if (!existsSync(path.join(dir, '.archcanvas', 'main.yaml'))) throw new Error('no project found there');
  return new NodeFileSystem(realpathSync(dir));
};

function resolveDisk(dir: string, open: ProjectOpener | null = diskOpener) {
  return loadResolvedProject(new NodeFileSystem(dir), open);
}

/** Plain YAML: patch entries may omit `type`, so the Canvas-validating serializer can't write them. */
const y = (d: Record<string, unknown>) => stringify(d);

/** In-memory projects by name; `projects.<name>.path` is the key here. */
function memProjects(projects: Record<string, Record<string, string>>) {
  const byName = new Map<string, InMemoryFileSystem>();
  for (const [name, files] of Object.entries(projects)) {
    const fs = new InMemoryFileSystem(name);
    fs.seed(files);
    byName.set(name, fs);
  }
  const open: ProjectOpener = async ({ entry }) => {
    const fs = byName.get(pathOf(entry));
    if (!fs) throw new Error('no project found there');
    return fs;
  };
  return { fs: (name: string) => byName.get(name)! as FileSystem, open };
}

const canvas = (view: ResolvedView, file: string) => view.project.byFile.get(`.archcanvas/${file}`)!.data;
const nodeOf = (view: ResolvedView, file: string, id: string) =>
  (canvas(view, file).nodes ?? []).find((n) => n.id === id) as Record<string, unknown> | undefined;
const touch = (view: ResolvedView, name: string, id: string) => view.provenance.get(name)?.nodes.get(id);
const codes = (view: ResolvedView) => view.issues.map((i) => i.code);

async function loadError(p: Promise<unknown>): Promise<ProjectLoadError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ProjectLoadError);
    return e as ProjectLoadError;
  }
  throw new Error('expected a ProjectLoadError');
}

const baseMain = {
  apiVersion: 'v1',
  project: { name: 'Base' },
  nodes: [
    { id: 'api', type: 'compute/service', codeRefs: ['src/api.ts'] },
    { id: 'svc', ref: 'svc.yaml' },
  ],
  edges: [{ from: { node: 'api' }, to: { node: '@svc/worker' }, protocol: 'gRPC' }],
};
const baseSvc = {
  apiVersion: 'v1',
  id: 'svc',
  type: 'compute/service',
  nodes: [
    { id: 'worker', type: 'compute/worker' },
    { id: 'queue', type: 'messaging/message-queue' },
  ],
};
const baseFiles = { '.archcanvas/main.yaml': y(baseMain), '.archcanvas/svc.yaml': y(baseSvc) };
const extMain = (extra: Record<string, unknown> = {}) =>
  y({ apiVersion: 'v1', extends: 'base', projects: { base: { path: 'base' } }, ...extra });

describe('loadResolvedProject — no extends', () => {
  it('behaves exactly like loadProject', async () => {
    const dir = path.join(CHAIN, 'core');
    const view = await resolveDisk(dir);
    const plain = await loadProject(new NodeFileSystem(dir));
    expect(view.self).toBe('self');
    expect(view.chain.map((h) => h.name)).toEqual(['self']);
    expect(view.project).toEqual(plain);
    expect(view.issues).toEqual(plain.errors);
    expect([...view.provenance.keys()].sort()).toEqual(['jobs', 'main', 'svc']);
    for (const prov of view.provenance.values()) {
      expect([...prov.nodes.values()].every((t) => t.origin === 'base' && t.project === 'self')).toBe(true);
    }
  });

  it('needs no opener', async () => {
    const view = await resolveDisk(path.join(CHAIN, 'core'), null);
    expect(view.chain).toHaveLength(1);
  });
});

describe('loadResolvedProject — chains', () => {
  it('cluster resolves to base\'s three nodes plus three zones', async () => {
    const view = await resolveDisk(path.join(FIXTURES, 'extends/cluster'));
    expect(view.chain.map((h) => h.name)).toEqual(['app', 'self']);
    const ids = (view.project.root.data.nodes ?? []).map((n) => n.id);
    expect(ids).toEqual(['api', 'agent-runtime', 'object-store', 'cluster', 'platform', 'tenant']);
    expect(view.project.root.data.project?.name).toBe('Base');
    expect(view.project.root.data.extends).toBeUndefined();
    expect(view.issues).toEqual([]);
    expect(touch(view, 'main', 'api')).toEqual({ origin: 'base', project: 'app' });
    expect(touch(view, 'main', 'tenant')).toEqual({ origin: 'added', project: 'self' });
  });

  it('three-level chain: provenance shows the last-touching project', async () => {
    const view = await resolveDisk(path.join(CHAIN, 'onprem'));
    expect(view.chain.map((h) => h.name)).toEqual(['core', 'cloud', 'self']);
    expect(view.issues).toEqual([]);
    expect(view.project.root.data.project?.name).toBe('On-prem');
    expect(nodeOf(view, 'main.yaml', 'db')?.args).toEqual({ engine: 'SQLite' });
    expect(touch(view, 'main', 'db')).toEqual({ origin: 'enriched', project: 'self' });
    expect(touch(view, 'main', 'gateway')).toEqual({ origin: 'added', project: 'cloud' });
    expect(touch(view, 'main', 'api')).toEqual({ origin: 'base', project: 'core' });
    expect(touch(view, 'svc', 'worker')).toEqual({ origin: 'enriched', project: 'cloud' });
    expect(touch(view, 'svc', 'queue')).toEqual({ origin: 'base', project: 'core' });
    expect(nodeOf(view, 'svc.yaml', 'worker')?.args).toEqual({ replicas: 3 });
  });

  it('an added subsystem loads with origin added, and an extension can patch it', async () => {
    const cloud = await resolveDisk(path.join(CHAIN, 'cloud'));
    expect(cloud.issues).toEqual([]);
    expect(cloud.project.canvases.get('billing')?.filePath).toBe('.archcanvas/billing.yaml');
    expect(touch(cloud, 'billing', 'invoicer')).toEqual({ origin: 'added', project: 'self' });
    expect(touch(cloud, 'main', 'billing')).toEqual({ origin: 'added', project: 'self' });

    const onprem = await resolveDisk(path.join(CHAIN, 'onprem'));
    expect(touch(onprem, 'billing', 'invoicer')).toEqual({ origin: 'enriched', project: 'self' });
    expect(touch(onprem, 'billing', 'ledger')).toEqual({ origin: 'added', project: 'cloud' });
    expect(nodeOf(onprem, 'billing.yaml', 'invoicer')?.args).toEqual({ schedule: 'nightly' });
  });

  it('nested patch refs apply, two levels deep', async () => {
    const view = await resolveDisk(path.join(CHAIN, 'nested/ext'));
    expect(view.issues).toEqual([]);
    expect(nodeOf(view, 'main.yaml', 'outer')?.contains).toEqual(['svc']);
    expect(nodeOf(view, 'svc.yaml', 'inner')?.contains).toEqual(['worker']);
    expect(nodeOf(view, 'store.yaml', 'bucket')?.args).toEqual({ provider: 'MinIO' });
    expect(touch(view, 'store', 'bucket')).toEqual({ origin: 'enriched', project: 'self' });
    expect([...view.project.byFile.keys()]).toEqual([
      '.archcanvas/main.yaml',
      '.archcanvas/svc.yaml',
      '.archcanvas/store.yaml',
    ]);
  });

  it('an unpatched subsystem is inherited unchanged', async () => {
    const view = await resolveDisk(path.join(CHAIN, 'onprem'));
    const core = await loadProject(new NodeFileSystem(path.join(CHAIN, 'core')));
    expect(canvas(view, 'jobs.yaml')).toEqual(core.byFile.get('.archcanvas/jobs.yaml')!.data);
    expect(touch(view, 'jobs', 'cron')).toEqual({ origin: 'base', project: 'core' });
    expect(view.project.canvases.get('jobs')?.filePath).toBe('.archcanvas/jobs.yaml');
    expect(view.project.canvases.get(ROOT_CANVAS_KEY)?.filePath).toBe('.archcanvas/main.yaml');
  });

  it('passes the declaring project as `from` at every level', async () => {
    const calls: { name: string; entry: unknown; from: string | null }[] = [];
    const spy: ProjectOpener = async (p) => {
      calls.push({ name: p.name, entry: p.entry, from: p.from.getPath() });
      return diskOpener(p);
    };
    await resolveDisk(path.join(CHAIN, 'onprem'), spy);
    expect(calls).toEqual([
      { name: 'cloud', entry: { path: '../cloud' }, from: path.join(CHAIN, 'onprem') },
      { name: 'core', entry: { path: '../core' }, from: path.join(CHAIN, 'cloud') },
    ]);
  });

  it("passes the declaring project's whole entry", async () => {
    const entry = { path: 'base', git: 'https://github.com/acme/base', rev: 'a'.repeat(40), description: 'Base', owner: 'x' };
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'base', projects: { base: entry } }) },
    });
    const calls: { name: string; entry: unknown }[] = [];
    await loadResolvedProject(fs('ext'), async (p) => {
      calls.push({ name: p.name, entry: p.entry });
      return open(p);
    });
    expect(calls).toEqual([{ name: 'base', entry }]);
  });

  it('records which project wrote each path-bearing field', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: { '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'api', description: 'enriched' }] }) },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(touch(view, 'main', 'api')).toEqual({ origin: 'enriched', project: 'self' });
    expect(view.provenance.get('main')?.pathFields.get('api')?.get('codeRefs')).toBe('base');
  });
});

describe('loadResolvedProject — base errors throw ProjectLoadError', () => {
  it('base-unreachable: the declared path does not exist', async () => {
    const err = await loadError(resolveDisk(path.join(CHAIN, 'dangling')));
    expect(err.reason).toBe('base-unreachable');
    expect(err.message).toContain("'gone'");
  });

  it('base-unreachable: the opener throws', async () => {
    const throwing: ProjectOpener = async () => {
      throw new Error('EACCES: permission denied');
    };
    const err = await loadError(resolveDisk(path.join(CHAIN, 'cloud'), throwing));
    expect(err.reason).toBe('base-unreachable');
    expect(err.message).toContain('permission denied');
  });

  it('base-unreachable: no opener on this platform', async () => {
    const err = await loadError(resolveDisk(path.join(CHAIN, 'cloud'), null));
    expect([err.reason, err.message]).toEqual([
      'base-unreachable',
      "Base project 'core' cannot be opened: this platform cannot open other projects",
    ]);
  });

  it('an opener throwing PinError invalid is base-unloadable with its message', async () => {
    const { fs } = memProjects({ ext: { '.archcanvas/main.yaml': extMain() } });
    const message = 'projects.base: rev must be a full 40-character commit id';
    const err = await loadError(
      loadResolvedProject(fs('ext'), async () => {
        throw new PinError('invalid', message);
      }),
    );
    expect([err.reason, err.message]).toEqual(['base-unloadable', message]);
  });

  it("an opener throwing PinError no-rev for a base's own declaration is base-unloadable, naming the declarer", async () => {
    const { fs, open } = memProjects({
      ext: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'mid', projects: { mid: { path: 'mid' } } }) },
      mid: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'core', projects: { core: { path: 'core' } } }) },
    });
    const message = "projects.core has no rev yet: run 'archcanvas update core', or use Update in the app";
    const err = await loadError(
      loadResolvedProject(fs('ext'), async (p) => {
        if (p.name === 'core') throw new PinError('no-rev', message);
        return open(p);
      }),
    );
    expect([err.reason, err.message]).toEqual(['base-unloadable', `Base project 'mid': ${message}`]);
  });

  it('an opener throwing any other PinError is base-unreachable with its message', async () => {
    const { fs } = memProjects({ ext: { '.archcanvas/main.yaml': extMain() } });
    const message = 'projects.base: https://github.com/acme/base was not found; check the owner and repository name';
    const err = await loadError(
      loadResolvedProject(fs('ext'), async () => {
        throw new PinError('not-found', message);
      }),
    );
    expect([err.reason, err.message]).toEqual(['base-unreachable', `Base project 'base' cannot be opened: ${message}`]);
  });

  it.each([
    ['a numeric rev', 'rev: 1234567', 'projects.base: rev must be a full 40-character commit id'],
    [
      'a numeric path',
      `rev: ${'a'.repeat(40)}\n    path: 5`,
      "projects.base: path must be a folder inside the repo: relative, without '..' or a leading '/'",
    ],
  ])('%s costs only the base: the own main.yaml loads, the base is base-unloadable', async (_n, fields, message) => {
    const fs = new InMemoryFileSystem('ext');
    fs.seed({
      '.archcanvas/main.yaml': `apiVersion: v1\nextends: base\nprojects:\n  base:\n    git: https://github.com/acme/base\n    ${fields}\n`,
    });
    const pins: ProjectOpener = async ({ name, entry }) => {
      parsePin(name, entry);
      throw new Error('the entry parsed');
    };
    const err = await loadError(loadResolvedProject(fs, pins));
    expect([err.reason, err.message]).toEqual(['base-unloadable', message]);
  });

  it('an opener throwing anything else is base-unreachable', async () => {
    const { fs } = memProjects({ ext: { '.archcanvas/main.yaml': extMain() } });
    const err = await loadError(
      loadResolvedProject(fs('ext'), async () => {
        throw new Error('offline');
      }),
    );
    expect([err.reason, err.message]).toEqual(['base-unreachable', "Base project 'base' cannot be opened: offline"]);
  });

  it('base-unloadable: the base main.yaml is unparseable', async () => {
    const { fs, open } = memProjects({
      base: { '.archcanvas/main.yaml': 'nodes: [unclosed' },
      ext: { '.archcanvas/main.yaml': extMain() },
    });
    const err = await loadError(loadResolvedProject(fs('ext'), open));
    expect(err.reason).toBe('base-unloadable');
    expect(err.message).toContain("'base'");
    expect(err.message).not.toMatch(/\n/);
  });

  it('base-unloadable: the base main.yaml has an unsupported version', async () => {
    const { fs, open } = memProjects({
      base: { '.archcanvas/main.yaml': 'apiVersion: v9\nproject: { name: B }\n' },
      ext: { '.archcanvas/main.yaml': extMain() },
    });
    const err = await loadError(loadResolvedProject(fs('ext'), open));
    expect(err.reason).toBe('base-unloadable');
  });

  it('base-unloadable: extends names no projects: entry', async () => {
    const { fs, open } = memProjects({
      ext: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'missing', projects: {} }) },
    });
    const err = await loadError(loadResolvedProject(fs('ext'), open));
    expect(err.reason).toBe('base-unloadable');
    expect(err.message).toContain("'missing'");
  });

  it('extends-cycle: two projects extend each other', async () => {
    const err = await loadError(resolveDisk(path.join(CHAIN, 'cycle-a')));
    expect(err.reason).toBe('extends-cycle');
  });

  it('extends-cycle: a project that extends itself via path .', async () => {
    const err = await loadError(resolveDisk(path.join(CHAIN, 'self-loop')));
    expect(err.reason).toBe('extends-cycle');
  });

  it('extends-cycle: in memory, where projects have no folder path, by instance', async () => {
    const { fs, open } = memProjects({
      a: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'b', projects: { b: { path: 'b' } } }) },
      b: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'a', projects: { a: { path: 'a' } } }) },
    });
    const err = await loadError(loadResolvedProject(fs('a'), open));
    expect(err.reason).toBe('extends-cycle');
  });

  it('two distinct in-memory bases that share a projects: key are not a cycle', async () => {
    // Each project calls its base 'core', but they are different projects.
    const { fs, open } = memProjects({
      ext: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'core', projects: { core: { path: 'mid' } } }) },
      mid: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', extends: 'core', projects: { core: { path: 'deep' } } }) },
      deep: { '.archcanvas/main.yaml': y({ apiVersion: 'v1', project: { name: 'Deep' }, nodes: [] }) },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.chain.map((h) => h.name)).toEqual(['core', 'core', 'self']);
    expect(view.project.root.data.project?.name).toBe('Deep');
  });

  it('the opened project keeps loadProject\'s own reasons', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/main.yaml': 'apiVersion: v9\n' });
    expect((await loadError(loadResolvedProject(fs, null))).reason).toBe('version-unsupported');
  });
});

describe('loadResolvedProject — patch-tree issues', () => {
  it('patch-ref-conflict: one subsystem patched through two parents with different files', async () => {
    const view = await resolveDisk(path.join(CHAIN, 'diamond-conflict/ext'));
    const conflict = view.issues.filter((i) => i.code === 'patch-ref-conflict');
    expect(conflict).toHaveLength(1);
    expect(conflict[0]).toMatchObject({ severity: 'error', file: '.archcanvas/right.yaml' });
    expect(conflict[0].message).toContain('shared-left.yaml');
    expect(conflict[0].message).toContain('shared-right.yaml');
    expect(nodeOf(view, 'shared.yaml', 'cache')?.args).toEqual({ engine: 'Redis' });
  });

  it('the same patch file named through two parents is fine', async () => {
    const shared = { apiVersion: 'v1', id: 'shared', type: 'compute/service', nodes: [{ id: 'c', type: 'data/cache' }] };
    const side = (id: string) => ({ apiVersion: 'v1', id, type: 'compute/service', nodes: [{ id: 'shared', ref: 'shared.yaml' }] });
    const { fs, open } = memProjects({
      base: {
        '.archcanvas/main.yaml': y({ apiVersion: 'v1', project: { name: 'B' }, nodes: [{ id: 'l', ref: 'l.yaml' }, { id: 'r', ref: 'r.yaml' }] }),
        '.archcanvas/l.yaml': y(side('l')),
        '.archcanvas/r.yaml': y(side('r')),
        '.archcanvas/shared.yaml': y(shared),
      },
      ext: {
        '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'l', ref: 'l.yaml' }, { id: 'r', ref: 'r.yaml' }] }),
        '.archcanvas/l.yaml': y({ nodes: [{ id: 'shared', ref: 'shared.yaml' }] }),
        '.archcanvas/r.yaml': y({ nodes: [{ id: 'shared', ref: 'shared.yaml' }] }),
        '.archcanvas/shared.yaml': y({ nodes: [{ id: 'c', args: { engine: 'Redis' } }] }),
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([]);
    expect(nodeOf(view, 'shared.yaml', 'c')?.args).toEqual({ engine: 'Redis' });
  });

  it('a broken patch file is reported and skipped, and does not throw', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: {
        '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] }),
        '.archcanvas/svc-patch.yaml': y({ nodes: [{ id: 'worker', type: 42 }] }),
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'file-invalid', file: '.archcanvas/svc-patch.yaml' }),
    ]);
    expect(canvas(view, 'svc.yaml')).toEqual(baseSvc);
  });

  it('a missing patch file is ref-load-failed on the parent patch', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: { '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', ref: 'nope.yaml' }] }) },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'ref-load-failed', file: '.archcanvas/main.yaml' }),
    ]);
  });

  it('a patch file with CRLF line endings and a BOM still loads', async () => {
    const crlf = (s: string) => '﻿' + s.replace(/\n/g, '\r\n');
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: {
        '.archcanvas/main.yaml': crlf(extMain({ nodes: [{ id: 'svc', ref: 'svc.yaml' }] })),
        '.archcanvas/svc.yaml': crlf(y({ nodes: [{ id: 'worker', args: { replicas: 2 } }] })),
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([]);
    expect(nodeOf(view, 'svc.yaml', 'worker')?.args).toEqual({ replicas: 2 });
  });

  it('merge markers in a patch file give file-unparseable, and the extension is still evaluated', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: {
        '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', ref: 'svc.yaml' }, { id: 'web', type: 'client/web-app', add: true }] }),
        '.archcanvas/svc.yaml': 'nodes:\n<<<<<<< HEAD\n  - id: worker\n=======\n  - id: queue\n>>>>>>> other\n',
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'file-unparseable', file: '.archcanvas/svc.yaml' }),
    ]);
    expect(nodeOf(view, 'main.yaml', 'web')).toBeDefined();
    expect(canvas(view, 'svc.yaml')).toEqual(baseSvc);
  });

  it('removing a node targeted by a parent\'s @ref edge gives cross-scope-ref-unresolved on the patch', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: {
        '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] }),
        '.archcanvas/svc-patch.yaml': y({ nodes: [{ id: 'worker', remove: true }] }),
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'cross-scope-ref-unresolved', file: '.archcanvas/svc-patch.yaml' }),
    ]);
    expect(view.issues[0].project).toBeUndefined();
    expect(view.issues[0].message).toContain('@svc/worker');
  });

  it('an inherited cross-scope problem points at the base, tagged with its name', async () => {
    const { fs, open } = memProjects({
      base: { ...baseFiles, '.archcanvas/svc.yaml': y({ ...baseSvc, nodes: [{ id: 'queue', type: 'messaging/message-queue' }] }) },
      ext: { '.archcanvas/main.yaml': extMain() },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'cross-scope-ref-unresolved', file: '.archcanvas/main.yaml', project: 'base' }),
    ]);
  });

  it('issues from a base project carry its name', async () => {
    const { fs, open } = memProjects({
      base: { ...baseFiles, '.archcanvas/main.yaml': y({ ...baseMain, nodes: [...baseMain.nodes, { id: 'gone', ref: 'gone.yaml' }] }) },
      ext: { '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'ghost', description: 'x' }] }) },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'ref-load-failed', file: '.archcanvas/main.yaml', project: 'base' }),
      expect.objectContaining({ code: 'patch-target-missing', file: '.archcanvas/main.yaml' }),
    ]);
    expect(view.issues[1].project).toBeUndefined();
  });

  it('an added subsystem whose file name collides with a base canvas is file-invalid', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: {
        '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc2', ref: 'svc.yaml', add: true }] }),
        '.archcanvas/svc.yaml': y({ apiVersion: 'v1', id: 'svc2', type: 'compute/service' }),
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(codes(view)).toEqual(['file-invalid']);
    expect(view.issues[0].file).toBe('.archcanvas/svc.yaml');
    expect(canvas(view, 'svc.yaml')).toEqual(baseSvc);
  });

  it.each(['../svc.yaml', 'sub/svc.yaml', 'svc'])('an added subsystem with the bad ref %j is ref-invalid, not a name clash', async (ref) => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: { '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc2', ref, add: true }] }) },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'ref-invalid', file: '.archcanvas/main.yaml', target: ref }),
    ]);
  });

  it('extends outside the root is file-invalid', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: {
        '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', ref: 'svc.yaml' }] }),
        '.archcanvas/svc.yaml': y({ extends: 'base', nodes: [{ id: 'worker', args: { replicas: 2 } }] }),
      },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([
      expect.objectContaining({ code: 'file-invalid', file: '.archcanvas/svc.yaml' }),
    ]);
  });

  it('a subsystem whose ref node an extension removes leaves the view', async () => {
    const { fs, open } = memProjects({
      base: baseFiles,
      ext: { '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', remove: true }] }) },
    });
    const view = await loadResolvedProject(fs('ext'), open);
    expect(view.issues).toEqual([]);
    expect([...view.project.byFile.keys()]).toEqual(['.archcanvas/main.yaml']);
    expect([...view.provenance.keys()]).toEqual(['main']);
  });
});

describe('loadResolvedProject — { append } in patch files', () => {
  const APPEND = path.join(FIXTURES, 'extends-append');

  it('appends through three projects, each entry owned by the project that wrote it', async () => {
    const view = await resolveDisk(path.join(APPEND, 'onprem'));
    expect(view.issues).toEqual([]);
    const main = canvas(view, 'main.yaml');
    const prov = view.provenance.get('main')!;

    expect(main.codeRefs).toEqual(['src/core.go', 'src/cloud.go']);
    expect(prov.rootPathFields.get('codeRefs')).toEqual(['core', 'cloud']);

    const api = nodeOf(view, 'main.yaml', 'api')!;
    expect(api.codeRefs).toEqual(['src/api.go', 'src/cloud-api.go', 'src/onprem-api.go']);
    expect(api.notes).toEqual([
      { author: 'core', content: 'Serves the public API' },
      { author: 'onprem', content: 'Runs on the rack' },
    ]);
    expect(prov.pathFields.get('api')?.get('codeRefs')).toEqual(['core', 'cloud', 'self']);

    const zone = nodeOf(view, 'main.yaml', 'private')!;
    expect(zone.contains).toEqual(['api', 'db', 'cache', 'ledger']);
    expect(zone.enforcedBy).toEqual([
      { kind: 'firewall', decision: 'docs/firewall.md' },
      { kind: 'waf', decision: 'docs/waf.md' },
    ]);
    expect(prov.pathFields.get('private')?.get('enforcedBy')).toEqual(['core', 'cloud']);

    expect(nodeOf(view, 'main.yaml', 'ledger')).toMatchObject({ type: 'data/database', codeRefs: ['src/ledger.go'] });
    expect(prov.pathFields.get('ledger')?.get('codeRefs')).toBe('self');

    const [webApi, apiDb] = main.edges!;
    expect(webApi.enforcedBy).toEqual([
      { kind: 'mtls', decision: 'docs/mtls.md' },
      { kind: 'vpn', decision: 'docs/vpn.md' },
    ]);
    expect(prov.edgePathFields.get('web→api')).toEqual(['core', 'self']);
    expect(apiDb.entities).toEqual(['Order', 'Invoice']);

    expect(main.entities).toEqual([{ name: 'Order', codeRefs: ['src/order.go', 'src/cloud-order.go'] }, { name: 'Invoice' }]);
    expect(prov.entityPathFields.get('Order')).toEqual(['core', 'cloud']);
  });

  it('a project with no extends owns every path field itself, entities included', async () => {
    const view = await resolveDisk(path.join(APPEND, 'core'));
    const prov = view.provenance.get('main')!;
    expect(prov.entityPathFields.get('Order')).toBe('self');
    expect(prov.pathFields.get('api')?.get('codeRefs')).toBe('self');
  });

  describe('{ append } outside a patch file is file-invalid', () => {
    const appendNode = { id: 'w', type: 'compute/worker', codeRefs: { append: ['w.ts'] } };

    it('in a subsystem of a project with no extends', async () => {
      const fs = new InMemoryFileSystem('plain');
      fs.seed({
        '.archcanvas/main.yaml': y({ ...baseMain }),
        '.archcanvas/svc.yaml': y({ ...baseSvc, nodes: [appendNode] }),
      });
      const view = await loadResolvedProject(fs, null);
      expect(view.issues).toEqual([expect.objectContaining({ code: 'file-invalid', file: '.archcanvas/svc.yaml' })]);
    });

    it('in a subsystem the extending project adds (a full canvas)', async () => {
      const { fs, open } = memProjects({
        base: baseFiles,
        ext: {
          '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'jobs', ref: 'jobs.yaml', add: true }] }),
          '.archcanvas/jobs.yaml': y({ apiVersion: 'v1', id: 'jobs', type: 'compute/service', nodes: [appendNode] }),
        },
      });
      const view = await loadResolvedProject(fs('ext'), open);
      expect(view.issues).toEqual([expect.objectContaining({ code: 'file-invalid', file: '.archcanvas/jobs.yaml' })]);
    });

    it("in a base's own subsystem, reported with the base's name", async () => {
      const { fs, open } = memProjects({
        base: { ...baseFiles, '.archcanvas/svc.yaml': y({ ...baseSvc, nodes: [appendNode] }) },
        ext: { '.archcanvas/main.yaml': extMain() },
      });
      const view = await loadResolvedProject(fs('ext'), open);
      expect(view.issues).toEqual([
        expect.objectContaining({ code: 'file-invalid', file: '.archcanvas/svc.yaml', project: 'base' }),
      ]);
    });

    it('but in a subsystem patch file it applies', async () => {
      const { fs, open } = memProjects({
        base: baseFiles,
        ext: {
          '.archcanvas/main.yaml': extMain({ nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] }),
          '.archcanvas/svc-patch.yaml': y({ codeRefs: { append: ['svc.ts'] }, nodes: [{ id: 'worker', codeRefs: { append: ['w.ts'] } }] }),
        },
      });
      const view = await loadResolvedProject(fs('ext'), open);
      expect(view.issues).toEqual([]);
      expect(canvas(view, 'svc.yaml').codeRefs).toEqual(['svc.ts']);
      expect(nodeOf(view, 'svc.yaml', 'worker')?.codeRefs).toEqual(['w.ts']);
    });
  });
});
