import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { stringify } from 'yaml';
import { createSnapshotStore, memorySnapshotRoot, selectProjectFiles, vendorBases, type MetaStore } from '@/shell/snapshot';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { MARKER, type EnsureDeps } from '@/storage/pins/ensurePin';
import { fakeGitHub, type FakeGitHub, type FakeRepo } from '../../helpers/fakeGitHub';
import { pick } from './pickedFiles';

const AAA = 'a'.repeat(40);
const CCC = 'c'.repeat(40);
const copyOf = (repo: string, rev: string) => `archcanvas/vendor/github.com/acme/${repo}/${rev}`;
const pinTo = (repo: string, rev: string) => ({ git: `https://github.com/acme/${repo}`, rev });

const PLATFORM_MAIN = stringify({ apiVersion: 'archcanvas/v1', project: { name: 'Platform' }, nodes: [{ id: 'api', type: 'compute/service' }] });
const PLATFORM_TYPE = 'kind: NodeDef\nmetadata:\n  name: t\n';
const CORE_MAIN = stringify({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [{ id: 'db', type: 'data/database' }] });
/** Platform extending core. */
const PLATFORM_ON_CORE = stringify({
  apiVersion: 'archcanvas/v1',
  extends: 'core',
  projects: { core: pinTo('core', CCC) },
  nodes: [{ id: 'api', add: true, type: 'compute/service' }],
});
const extendsPlatform = stringify({
  apiVersion: 'archcanvas/v1',
  extends: 'platform',
  projects: { platform: pinTo('platform', AAA) },
  nodes: [],
});

function platform(main = PLATFORM_MAIN): FakeRepo {
  return {
    owner: 'acme',
    repo: 'platform',
    commits: { [AAA]: { 'archcanvas/main.yaml': main, 'archcanvas/nodedefs/t.yaml': PLATFORM_TYPE, 'README.md': '# not copied\n' } },
  };
}

function copyWith(main: string): InMemoryFileSystem {
  const fs = new InMemoryFileSystem('copy');
  fs.seed({ 'archcanvas/main.yaml': main });
  return fs;
}

describe('vendorBases', () => {
  let fake: FakeGitHub;
  let ensure: EnsureDeps;

  function github(repos: FakeRepo[]) {
    fake = fakeGitHub(repos);
    ensure = { fetch: fake.fetch, tokenFor: async () => undefined };
  }

  beforeEach(() => github([platform()]));
  afterEach(() => vi.restoreAllMocks());

  it('vendorBases downloads a public base into the copy', async () => {
    const copy = copyWith(extendsPlatform);
    expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });

    const dir = copyOf('platform', AAA);
    expect(await copy.readFile(`${dir}/archcanvas/main.yaml`)).toBe(PLATFORM_MAIN);
    expect(await copy.readFile(`${dir}/archcanvas/nodedefs/t.yaml`)).toBe(PLATFORM_TYPE);
    expect(await copy.exists(`${dir}/${MARKER}`)).toBe(true);
    expect(await copy.exists(`${dir}/README.md`)).toBe(false);
    expect(fake.requests.length).toBeGreaterThan(0);
  });

  it('vendorBases records a missing transitive base', async () => {
    for (const core of [
      { owner: 'acme', repo: 'core', private: true, commits: { [CCC]: { 'archcanvas/main.yaml': CORE_MAIN } } },
      { owner: 'acme', repo: 'core', commits: {} },
      null,
    ]) {
      github([platform(PLATFORM_ON_CORE), ...(core ? [core] : [])]);
      const copy = copyWith(extendsPlatform);
      await expect(vendorBases(copy, ensure)).resolves.toEqual({ missing: ['core'] });
      // The base that could be saved is kept.
      expect(await copy.exists(`${copyOf('platform', AAA)}/${MARKER}`)).toBe(true);
      expect(await copy.exists(copyOf('core', CCC))).toBe(false);
    }
  });

  it('a whole chain is saved, each base beside the others', async () => {
    github([platform(PLATFORM_ON_CORE), { owner: 'acme', repo: 'core', commits: { [CCC]: { 'archcanvas/main.yaml': CORE_MAIN } } }]);
    const copy = copyWith(extendsPlatform);
    expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });
    expect(await copy.readFile(`${copyOf('core', CCC)}/archcanvas/main.yaml`)).toBe(CORE_MAIN);
    expect(await copy.exists(`${copyOf('core', CCC)}/${MARKER}`)).toBe(true);
  });

  it('offline, an unsaved base is recorded and nothing throws', async () => {
    const copy = copyWith(extendsPlatform);
    const down = { ...ensure, fetch: (() => Promise.reject(new TypeError('Load failed'))) as typeof fetch };
    await expect(vendorBases(copy, down)).resolves.toEqual({ missing: ['platform'] });
  });

  it('a body that breaks off mid-download is recorded too', async () => {
    const copy = copyWith(extendsPlatform);
    const broken = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fake.fetch(input, init);
      if (!new URL(new Request(input).url).hostname.startsWith('raw.')) return res;
      return { ok: true, status: 200, headers: res.headers, arrayBuffer: () => Promise.reject(new TypeError('network connection lost')) } as unknown as Response;
    }) as typeof fetch;
    await expect(vendorBases(copy, { ...ensure, fetch: broken })).resolves.toEqual({ missing: ['platform'] });
  });

  it('a project without extends makes no request', async () => {
    const copy = copyWith(stringify({ apiVersion: 'archcanvas/v1', projects: { platform: pinTo('platform', AAA) }, nodes: [] }));
    expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });
    expect(fake.requests).toEqual([]);
    expect(Object.keys(copy.getAll())).toEqual(['archcanvas/main.yaml']);
  });

  it('a copy without a readable main.yaml has no base to save', async () => {
    for (const copy of [new InMemoryFileSystem('empty'), copyWith('nodes: [\n'), copyWith(stringify({ extends: 'platform' }))]) {
      expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });
    }
    expect(fake.requests).toEqual([]);
  });

  it('a base saved with its marker is kept without a request', async () => {
    const copy = copyWith(extendsPlatform);
    await vendorBases(copy, ensure);
    const before = fake.requests.length;
    expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });
    expect(fake.requests.length).toBe(before);
  });

  it('a saved base whose .complete marker did not arrive is downloaded again', async () => {
    const copy = copyWith(extendsPlatform);
    await vendorBases(copy, ensure);
    await copy.deleteFile(`${copyOf('platform', AAA)}/${MARKER}`);
    expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });
    expect(await copy.exists(`${copyOf('platform', AAA)}/${MARKER}`)).toBe(true);
  });

  it('downloads even when the caller would not', async () => {
    const copy = copyWith(extendsPlatform);
    expect(await vendorBases(copy, { ...ensure, mayDownload: false })).toEqual({ missing: [] });
    expect(await copy.exists(`${copyOf('platform', AAA)}/${MARKER}`)).toBe(true);
  });

  it('a base chain that loops ends', async () => {
    const coreOnPlatform = stringify({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: pinTo('platform', AAA) }, nodes: [] });
    github([platform(PLATFORM_ON_CORE), { owner: 'acme', repo: 'core', commits: { [CCC]: { 'archcanvas/main.yaml': coreOnPlatform } } }]);
    const copy = copyWith(extendsPlatform);
    expect(await vendorBases(copy, ensure)).toEqual({ missing: [] });
  });

  it('create saves a public base with the copy, and a missing one does not stop it', async () => {
    const root = new InMemoryFileSystem('opfs');
    const all = new Map();
    const meta: MetaStore = {
      get: async (id) => all.get(id),
      put: async (m) => void all.set(m.id, m),
      delete: async (id) => void all.delete(id),
      list: async () => [...all.values()],
    };
    github([platform(PLATFORM_ON_CORE)]);
    const store = createSnapshotStore({ root: async () => memorySnapshotRoot(root), meta, ensure });
    const sel = await selectProjectFiles(pick({ 'repo/archcanvas/main.yaml': extendsPlatform }));
    if (!sel.ok) throw new Error(sel.reason);

    const copy = await store.create(sel);
    const dir = `snapshots/${copy.id}/${copyOf('platform', AAA)}`;
    expect(await root.exists(`${dir}/${MARKER}`)).toBe(true);
    expect(await root.exists(`${dir}/archcanvas/nodedefs/t.yaml`)).toBe(true);
    // main.yaml, the base's two files and marker, and the .gitignore the download adds.
    expect(copy.files).toBe(5);
    expect(await store.open(copy.id)).toMatchObject({ ok: true });
  });
});
