import 'fake-indexeddb/auto';
import { defaultSession } from '@/session/bridge';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { stringify } from 'yaml';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FileSystem } from '@/platform/fileSystem';
import { openDB, STORE_NAME } from '@/platform/handleStore';
import { ensurePin } from '@/storage/pins/ensurePin';
import type { ProjectOpener } from '@/storage/extendsResolver';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { declaredBaseEntry, pinIdentity, useBaseStore } from '@/store/baseStore';
import { getCombined } from '@/store/combinedCanvas';
import { useFileStore } from '@/store/fileStore';
import { fakeGitHub, type FakeEntry, type FakeGitHubOptions } from '../../helpers/fakeGitHub';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { useRegistryStore } from '@/store/registryStore';
import { PinError, parsePin } from '@/storage/pins/pin';
import { memorySource, snapshotSource } from '@/platform/projectSource';

const y = (d: Record<string, unknown>) => stringify(d);

function mem(name: string, files: Record<string, string>): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed(files);
  return fs;
}

const core = () =>
  mem('core', {
    'archcanvas/main.yaml': y({
      apiVersion: 'archcanvas/v1',
      project: { name: 'Core' },
      nodes: [
        { id: 'api', type: 'compute/service' },
        { id: 'db', type: 'data/database' },
      ],
    }),
  });

const cloud = () =>
  mem('cloud', {
    'archcanvas/main.yaml': y({
      apiVersion: 'archcanvas/v1',
      extends: 'core',
      projects: { core: { path: 'core' } },
      nodes: [{ id: 'db', args: { engine: 'Postgres' } }, { id: 'gateway', add: true, type: 'compute/service' }],
    }),
  });

/** The opened project's root as fileStore holds it: extends `base`, declared at path `base`. */
function openedWith(base: string, extra: Record<string, unknown> = {}) {
  const fs = mem('app', {});
  const data = { apiVersion: 'archcanvas/v1', extends: base, projects: { [base]: { path: base } }, ...extra };
  useFileStore.setState({
    fs,
    status: 'loaded',
    project: {
      root: { filePath: 'archcanvas/main.yaml', data },
      canvases: new Map(),
      byFile: new Map(),
      errors: [],
      extends: base,
    } as never,
  });
  return fs;
}

const pathOf = (entry: unknown) => (entry as { path: string }).path;
const nothing = async (): Promise<FileSystem> => {
  throw new Error('no project found there');
};
const opener = (byPath: Record<string, FileSystem>): ProjectOpener => async (p) => byPath[pathOf(p.entry)] ?? nothing();

describe('baseStore', () => {
  beforeEach(() => {
    useBaseStore.getState().setOpenerOverride(null);
    useBaseStore.getState().reset();
  });

  it('load resolves the base chain into canvases by id and sets ready', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    const p = useBaseStore.getState().load();
    expect(useBaseStore.getState().status).toBe('loading');
    await p;
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.baseName).toBe('core');
    expect([...s.canvases.keys()]).toEqual([ROOT_CANVAS_KEY]);
    expect(s.canvases.get(ROOT_CANVAS_KEY)?.nodes?.map((n) => n.id)).toEqual(['api', 'db']);
    expect(s.chain.map((h) => h.name)).toEqual(['core']);
    expect(s.version).toBe(1);
  });


  it('a chain of three (core, cloud, onprem) loads cloud combined over core', async () => {
    openedWith('cloud');
    useBaseStore.getState().setOpenerOverride(opener({ cloud: cloud(), core: core() }));
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.chain.map((h) => h.name)).toEqual(['core', 'cloud']);
    const nodes = s.canvases.get(ROOT_CANVAS_KEY)?.nodes ?? [];
    expect(nodes.map((n) => n.id)).toEqual(['api', 'db', 'gateway']);
    expect((nodes.find((n) => n.id === 'db') as { args?: unknown }).args).toEqual({ engine: 'Postgres' });
  });

  it('issues from the immediate base are tagged with its name', async () => {
    const badCloud = mem('cloud', {
      'archcanvas/main.yaml': y({
        apiVersion: 'archcanvas/v1',
        extends: 'core',
        projects: { core: { path: 'core' } },
        nodes: [{ id: 'ghost', args: { a: 1 } }],
      }),
    });
    openedWith('cloud');
    useBaseStore.getState().setOpenerOverride(opener({ cloud: badCloud, core: core() }));
    await useBaseStore.getState().load();
    const { issues } = useBaseStore.getState();
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.project === 'cloud')).toBe(true);
  });

  it('an opener that finds nothing sets failed, with no canvases', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(nothing);
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.canvases.size).toBe(0);
    expect(s.message).toBeTruthy();
  });

  it('a base whose main.yaml fails sets failed with a message', async () => {
    openedWith('core');
    const broken = mem('core', { 'archcanvas/main.yaml': ': : not yaml [' });
    useBaseStore.getState().setOpenerOverride(opener({ core: broken }));
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.message).toBeTruthy();
    expect(s.canvases.size).toBe(0);
  });

  it('reset clears everything', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    await useBaseStore.getState().load();
    useBaseStore.getState().reset();
    const s = useBaseStore.getState();
    expect(s.status).toBe('idle');
    expect(s.canvases.size).toBe(0);
    expect(s.chain).toEqual([]);
    expect(s.issues).toEqual([]);
    expect(s.version).toBe(0);
    expect(s.baseName).toBeUndefined();
    expect(s.message).toBeUndefined();
    expect(s.repo).toBeUndefined();
    expect(s.failureKind).toBeUndefined();
    expect(s.downloading).toBe(false);
  });

  it('an opener that throws a PinError keeps its kind and its message whole', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(async () => {
      throw new PinError('path-not-found', "https://github.com/acme/core@aaaaaaa: no ArchCanvas project at / (it has no archcanvas/main.yaml)", 'acme');
    });
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.failureKind).toBe('path-not-found');
    expect(s.message).toBe('https://github.com/acme/core@aaaaaaa: no ArchCanvas project at / (it has no archcanvas/main.yaml)');
  });

  it('a load that finishes after a reset is dropped', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    const p = useBaseStore.getState().load();
    useBaseStore.getState().reset();
    await p;
    expect(useBaseStore.getState().status).toBe('idle');
    expect(useBaseStore.getState().canvases.size).toBe(0);
  });

  it('reload bumps version', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    await useBaseStore.getState().load();
    await useBaseStore.getState().reload();
    expect(useBaseStore.getState().version).toBe(2);
    expect(useBaseStore.getState().status).toBe('ready');
  });

  it('a failed reload keeps nothing partial', async () => {
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: core() }));
    await useBaseStore.getState().load();
    useBaseStore.getState().setOpenerOverride(nothing);
    await useBaseStore.getState().reload();
    expect(useBaseStore.getState().status).toBe('failed');
    expect(useBaseStore.getState().canvases.size).toBe(0);
  });

  it('exposes itself on window for e2e tests', () => {
    expect((window as unknown as Record<string, unknown>).__archcanvas_baseStore__).toBe(useBaseStore);
  });

  describe('openers see real filesystems', () => {
    it('hands the opener the original filesystem as `from`, and chain holds originals', async () => {
      const coreFs = core();
      const mid = mem('mid', {
        'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [] }),
      });
      openedWith('mid');
      const froms: FileSystem[] = [];
      useBaseStore.getState().setOpenerOverride(async ({ entry, from }) => {
        froms.push(from);
        return pathOf(entry) === 'mid' ? mid : pathOf(entry) === 'core' ? coreFs : nothing();
      });
      await useBaseStore.getState().load();
      expect(useBaseStore.getState().status).toBe('ready');
      expect(froms[1]).toBe(mid);
      expect(useBaseStore.getState().chain.map((h) => h.fs)).toEqual([coreFs, mid]);
    });
  });

  it('a base\'s stale official copy does not replace a newer built-in in the inherited types', async () => {
    const stale = [
      'kind: NodeDef', 'apiVersion: v1', 'metadata:', '  name: auth-provider', '  namespace: security',
      '  version: 1.0.0', '  displayName: Old', '  description: stale', '  icon: Shield', '  shape: octagon', 'spec: {}', '',
    ].join('\n');
    const withStale = mem('core', {
      'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [] }),
      'archcanvas/nodedefs/auth-provider.yaml': stale,
      'archcanvas/registry.lock.yaml': y({
        lockfileVersion: 1,
        resolvedAt: '2026-01-01T00:00:00.000Z',
        entries: { 'security/auth-provider': { version: '1.0.0', source: 'remote-official' } },
      }),
    });
    openedWith('core');
    useBaseStore.getState().setOpenerOverride(opener({ core: withStale }));
    await useBaseStore.getState().load();
    const { inherited } = useRegistryStore.getState();
    expect(inherited.has('security/auth-provider')).toBe(false);
    const { registry } = createRegistry(new Map([...loadBuiltins(), ...inherited]), new Map());
    expect(registry.resolve('security/auth-provider')?.metadata.version).toBe('1.2.0');
    expect(registry.resolve('security/auth-provider')?.metadata.tags).toContain('trust-enforcer');
  });
});

describe('baseStore — pinned bases', () => {
  const REV_A = 'a'.repeat(40);
  const REV_B = 'b'.repeat(40);
  const coreYaml = y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [{ id: 'api', type: 'compute/service' }, { id: 'db', type: 'data/database' }] });
  const pin = (repo: string, rev = REV_A, extra: Record<string, unknown> = {}) => ({ git: `https://github.com/acme/${repo}`, rev, ...extra });
  const copyOf = (repo: string, rev = REV_A) => `archcanvas/vendor/github.com/acme/${repo}/${rev}`;

  /** A fake GitHub with acme's repositories, each with one commit per rev. */
  function github(
    repos: Record<string, { private?: boolean; commits: Record<string, Record<string, FakeEntry>> }>,
    opts: FakeGitHubOptions = {},
  ) {
    const fake = fakeGitHub(Object.entries(repos).map(([repo, r]) => ({ owner: 'acme', repo, ...r })), opts);
    vi.stubGlobal('fetch', fake.fetch);
    return fake;
  }

  /** Opens `app` through fileStore: its main.yaml extends `core` with `entry`, plus `nodes` of its own. */
  async function openApp(entry: unknown, nodes: unknown[] = []) {
    const app = mem('app', { 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: entry }, nodes }) });
    await useFileStore.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(['loading', 'idle']).not.toContain(useBaseStore.getState().status));
    return app;
  }

  /** The open project becomes a view-only copy of `app`: the session's source says so. */
  function viewOnly(app: InMemoryFileSystem) {
    const copy = snapshotSource(app, 'app', 'copied just now');
    useFileStore.setState({ source: copy, fs: copy.fs });
  }

  beforeEach(() => {
    indexedDB.deleteDatabase('archcanvas');
    useBaseStore.getState().setOpenerOverride(null);
    useBaseStore.getState().reset();
    useFileStore.setState({ project: null, source: null, fs: null, status: 'idle', extendsBase: undefined, dirtyCanvases: new Set() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useBaseStore.getState().reset();
  });

  it('loads a pinned base into the combined view', async () => {
    github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } });
    const app = await openApp(pin('core'), [{ id: 'x', add: true, type: 'data/cache' }]);
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.message).toBeUndefined();
    expect(s.downloading).toBe(false);
    expect(s.chain.map((h) => h.name)).toEqual(['core']);
    expect(getCombined(defaultSession(), ROOT_CANVAS_KEY)!.canvas.nodes!.map((n) => n.id)).toEqual(['api', 'db', 'x']);
    expect(await app.exists(`${copyOf('core')}/archcanvas/main.yaml`)).toBe(true);
  });

  it('a base pinned into a folder of its repo loads that folder', async () => {
    github({ core: { commits: { [REV_A]: { 'services/core/archcanvas/main.yaml': coreYaml, 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', nodes: [] }) } } } });
    await openApp(pin('core', REV_A, { path: 'services/core' }));
    expect(useBaseStore.getState().status).toBe('ready');
    expect(useBaseStore.getState().canvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)).toEqual(['api', 'db']);
  });

  it('a private base is needs-cli, naming the repository', async () => {
    github({ core: { private: true, commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } });
    await openApp(pin('core'));
    const s = useBaseStore.getState();
    expect(s.status).toBe('needs-cli');
    expect(s.repo).toBe('acme/core');
    expect(s.failureKind).toBe('needs-token');
    expect(s.canvases.size).toBe(0);
    expect(s.downloading).toBe(false);
  });

  it('never sends a token, even one v0.26.0 saved', async () => {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put('tok-1', 'github-token:acme');
      tx.oncomplete = () => resolve();
    });
    db.close();
    // GitHub would serve the repository to tok-1, so a load that sent it would succeed.
    const fake = github({ core: { private: true, commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } }, { tokens: { 'tok-1': ['acme'] } });
    await openApp(pin('core'));
    expect(useBaseStore.getState().status).toBe('needs-cli');
    expect(fake.requests.some((r) => r.includes('/git/blobs/'))).toBe(false);
  });

  it('reaches not-saved for a view-only copy whose base copy is missing, without any request', async () => {
    const fake = github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } });
    const app = await openApp(pin('core'));
    expect(useBaseStore.getState().status).toBe('ready');
    await app.deleteFile(`${copyOf('core')}/archcanvas/complete.json`);
    const before = fake.requests.length;
    viewOnly(app);
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('not-saved');
    expect(s.baseName).toBe('core');
    expect(s.failureKind).toBe('not-saved');
    expect(s.canvases.size).toBe(0);
    expect(fake.requests.length).toBe(before);
  });

  it('a view-only copy loads an intact vendored base', async () => {
    github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } });
    const app = await openApp(pin('core'));
    viewOnly(app);
    await useBaseStore.getState().load();
    expect(useBaseStore.getState().status).toBe('ready');
  });

  it('a copy the CLI downloaded loads on Retry without any request to GitHub', async () => {
    const fake = github({ core: { private: true, commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } }, { tokens: { 'tok-1': ['acme'] } });
    const app = await openApp(pin('core'));
    expect(useBaseStore.getState().status).toBe('needs-cli');

    // What `archcanvas validate` does in this folder: download with the token the CLI found.
    await ensurePin(app, parsePin('core', pin('core')), { fetch: fake.fetch, tokenFor: async () => 'tok-1' });
    const before = fake.requests.length;

    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.canvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)).toEqual(['api', 'db']);
    expect(fake.requests.length).toBe(before);
  });

  it('an old path entry fails with the migration message', async () => {
    const fake = github({});
    await openApp({ path: '../core' });
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.failureKind).toBe('invalid');
    expect(s.message).toBe(
      'projects.core: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).',
    );
    expect(fake.requests).toEqual([]);
  });

  it('a pin message keeps its quotes and slashes', async () => {
    github({ core: { commits: { [REV_A]: { 'README.md': 'no project here' } } } });
    await openApp(pin('core', REV_A, { path: '/abs' }));
    expect(useBaseStore.getState().message).toBe(
      "projects.core: path must be a folder inside the repo: relative, without '..' or a leading '/'",
    );
    useBaseStore.getState().reset();
    await openApp(pin('core'));
    expect(useBaseStore.getState().status).toBe('failed');
    expect(useBaseStore.getState().failureKind).toBe('path-not-found');
    expect(useBaseStore.getState().message).toBe(
      'https://github.com/acme/core@aaaaaaa: no ArchCanvas project at / (it has no archcanvas/main.yaml)',
    );
  });

  it("an invalid entry inside the base names the base", async () => {
    const extendsOld = y({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: { path: '../platform' } }, nodes: [] });
    github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': extendsOld } } } });
    await openApp(pin('core'));
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.failureKind).toBe('invalid');
    expect(s.message).toBe(
      "Base project 'core': projects.platform: projects are git pins now. Add git: <GitHub URL> and rev: <commit>; path: is the folder inside that repo (local folders are no longer supported).",
    );
  });

  it("a base that extends an undeclared name names the base", async () => {
    github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', extends: 'platform', nodes: [] }) } } } });
    await openApp(pin('core'));
    expect(useBaseStore.getState().message).toBe(
      "Base project 'core': archcanvas/main.yaml: extends 'platform', which is not declared under projects:",
    );
  });

  it('a failure deeper in the chain keeps the name the resolver gave it', async () => {
    const coreExtends = y({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: pin('platform', REV_B) }, nodes: [] });
    github({
      core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreExtends } } },
      platform: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } },
    });
    await openApp(pin('core'));
    const s = useBaseStore.getState();
    expect(s.status).toBe('failed');
    expect(s.failureKind).toBe('rev-not-found');
    expect(s.repo).toBe('acme/platform');
    expect(s.message).toBe(
      "Base project 'platform' cannot be opened: https://github.com/acme/platform@bbbbbbb: commit bbbbbbb was not found in https://github.com/acme/platform; was the commit pushed?",
    );
  });

  it('a private base of the base is needs-cli, naming that repository', async () => {
    const coreExtends = y({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: pin('platform') }, nodes: [] });
    github({
      core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreExtends } } },
      platform: { private: true, commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } },
    });
    await openApp(pin('core'));
    const s = useBaseStore.getState();
    expect(s.status).toBe('needs-cli');
    expect(s.repo).toBe('acme/platform');
  });

  it('downloading is set while a download runs and cleared when the load settles', async () => {
    github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } });
    const seen: [string, boolean][] = [];
    const unsub = useBaseStore.subscribe((s) => seen.push([s.status, s.downloading]));
    try {
      await openApp(pin('core'));
      expect(seen).toContainEqual(['loading', true]);
      expect(useBaseStore.getState().downloading).toBe(false);
      seen.length = 0;
      await useBaseStore.getState().reload();
      expect(useBaseStore.getState().status).toBe('ready');
      expect(seen.some(([, downloading]) => downloading)).toBe(false);
    } finally {
      unsub();
    }
  });

  it('a replaced copy leaves the notice as the ready message', async () => {
    github({ core: { commits: { [REV_A]: { 'archcanvas/main.yaml': coreYaml } } } });
    const app = await openApp(pin('core'));
    expect(useBaseStore.getState().status).toBe('ready');
    await app.writeFile(`${copyOf('core')}/archcanvas/main.yaml`, y({ apiVersion: 'archcanvas/v1', nodes: [] }));
    await useBaseStore.getState().load();
    const s = useBaseStore.getState();
    expect(s.status).toBe('ready');
    expect(s.message).toBe(
      'https://github.com/acme/core@aaaaaaa: the downloaded copy was changed or incomplete, so it was downloaded again',
    );
    expect(s.canvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id)).toEqual(['api', 'db']);
  });
});

describe('declaredBaseEntry and pinIdentity', () => {
  const REV = 'A'.repeat(40);
  const project = (data: Record<string, unknown>, ext?: string) =>
    ({ root: { filePath: 'archcanvas/main.yaml', data }, canvases: new Map(), byFile: new Map(), errors: [], extends: ext }) as never;

  it("declaredBaseEntry is the opened project's own entry for its extends name", () => {
    const entry = { git: 'https://github.com/acme/core', rev: REV };
    expect(declaredBaseEntry(project({ projects: { core: entry } }, 'core'))).toBe(entry);
    expect(declaredBaseEntry(project({ projects: { core: entry } }))).toBeUndefined();
    expect(declaredBaseEntry(project({ projects: {} }, 'toString'))).toBeUndefined();
    expect(declaredBaseEntry(project({}, 'core'))).toBeUndefined();
  });

  it('pinIdentity is one string per copy: repository and commit in any case, the folder as written', () => {
    const id = pinIdentity({ git: 'https://github.com/Acme/Core.git', rev: REV, path: './services/Core/' });
    expect(id).toBe(`https://github.com/acme/core@${'a'.repeat(40)}#services/Core`);
    expect(pinIdentity({ git: 'https://github.com/acme/core/', rev: REV.toLowerCase(), path: 'services/Core' })).toBe(id);
    expect(pinIdentity({ git: 'https://github.com/acme/core', rev: REV, path: 'services/core' })).not.toBe(id);
    expect(pinIdentity({ git: 'https://github.com/acme/core', rev: REV })).toBe(`https://github.com/acme/core@${'a'.repeat(40)}#`);
  });

  it('pinIdentity is undefined for an entry that is not a pin', () => {
    expect(pinIdentity(undefined)).toBeUndefined();
    expect(pinIdentity({ path: '../core' })).toBeUndefined();
    expect(pinIdentity({ git: 'https://github.com/acme/core' })).toBeUndefined();
    expect(pinIdentity({ git: 'https://example.com/acme/core', rev: REV })).toBeUndefined();
  });
});
