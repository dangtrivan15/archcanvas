import { describe, it, expect } from 'vitest';
import { listProjectFiles, downloadFile, latestCommit, MAX_FILES } from '@/storage/pins/github';
import { PinError, type Pin, type PinTarget } from '@/storage/pins/pin';
import { fakeGitHub, type FakeRepo } from '../../../helpers/fakeGitHub';

const REV = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MAIN = 'name: svc\n';

function target(path: string, repo = 'proj'): PinTarget {
  return { name: 'svc', git: `https://github.com/fixtures/${repo}`, owner: 'fixtures', repo, path };
}
const pin = (path: string, repo = 'proj'): Pin => ({ ...target(path, repo), rev: REV });

function repo(files: FakeRepo['commits'][string], extra: Partial<FakeRepo> = {}): FakeRepo {
  return {
    owner: 'fixtures',
    repo: 'proj',
    branches: { main: HEAD },
    commits: { [REV]: files, [HEAD]: files },
    ...extra,
  };
}

const SERVICE = {
  'svc/.archcanvas/main.yaml': MAIN,
  'svc/.archcanvas/nodedefs/a.yaml': 'a: 1\n',
  'svc/.archcanvas/vendor/x/y.yaml': 'y: 1\n',
  'svc/src/app.ts': 'export {};\n',
};

async function rejection(promise: Promise<unknown>): Promise<PinError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(PinError);
    return e as PinError;
  }
  throw new Error('expected a rejection');
}

describe('listProjectFiles', () => {
  it('lists <path>/.archcanvas/** relative to the copy root, minus vendor/', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    const files = await listProjectFiles(pin('svc'), { fetch: fake.fetch });
    expect(files.map((f) => f.path).sort()).toEqual([
      '.archcanvas/main.yaml',
      '.archcanvas/nodedefs/a.yaml',
    ]);
    expect(files.find((f) => f.path === '.archcanvas/main.yaml')).toMatchObject({
      size: MAIN.length,
    });
  });

  it('lists a project at the repo root', async () => {
    const fake = fakeGitHub([repo({ '.archcanvas/main.yaml': MAIN, 'README.md': 'x' })]);
    const files = await listProjectFiles(pin(''), { fetch: fake.fetch });
    expect(files.map((f) => f.path)).toEqual(['.archcanvas/main.yaml']);
  });

  it('walks per segment when the tree is truncated', async () => {
    const fake = fakeGitHub([repo(SERVICE)], { truncateTrees: true });
    const files = await listProjectFiles(pin('svc'), { fetch: fake.fetch });
    expect(files.map((f) => f.path).sort()).toEqual([
      '.archcanvas/main.yaml',
      '.archcanvas/nodedefs/a.yaml',
    ]);
    expect(fake.requests.some((r) => r.includes('recursive=1'))).toBe(true);
    expect(fake.requests.some((r) => r.includes('/vendor'))).toBe(false);
  });

  it('refuses a symlink inside .archcanvas', async () => {
    const fake = fakeGitHub([
      repo({ ...SERVICE, 'svc/.archcanvas/link.yaml': { symlink: '../x' } }),
    ]);
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: fake.fetch }));
    expect(e.kind).toBe('unsupported-entry');
    expect(e.message).toContain('svc/.archcanvas/link.yaml');
  });

  it('refuses a symlink inside .archcanvas when the tree is truncated', async () => {
    const fake = fakeGitHub(
      [repo({ ...SERVICE, 'svc/.archcanvas/link.yaml': { symlink: '../x' } })],
      {
        truncateTrees: true,
      },
    );
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: fake.fetch }));
    expect(e.kind).toBe('unsupported-entry');
  });

  it('refuses a submodule on the way to path', async () => {
    const fake = fakeGitHub([repo({ svc: { submodule: 'c'.repeat(40) } })]);
    const e = await rejection(listProjectFiles(pin('svc/inner'), { fetch: fake.fetch }));
    expect(e.kind).toBe('unsupported-entry');
    expect(e.message).toContain('svc');
  });

  it('path-not-found for a missing folder', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    expect((await rejection(listProjectFiles(pin('nope'), { fetch: fake.fetch }))).kind).toBe(
      'path-not-found',
    );
  });

  it('path-not-found when path is a file', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    expect(
      (await rejection(listProjectFiles(pin('svc/src/app.ts'), { fetch: fake.fetch }))).kind,
    ).toBe('path-not-found');
  });

  it('path-not-found for a folder without .archcanvas/main.yaml', async () => {
    const fake = fakeGitHub([
      repo({ 'svc/.archcanvas/nodedefs/a.yaml': 'a: 1\n', 'other/x': 'x' }),
    ]);
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: fake.fetch }));
    expect(e.kind).toBe('path-not-found');
    expect(e.message).toContain('no ArchCanvas project');
    const e2 = await rejection(listProjectFiles(pin('other'), { fetch: fake.fetch }));
    expect(e2.message).toContain('no ArchCanvas project');
  });

  it('too-large past 500 files', async () => {
    const files: Record<string, string> = { '.archcanvas/main.yaml': MAIN };
    for (let i = 0; i < MAX_FILES; i++) files[`.archcanvas/nodedefs/n${i}.yaml`] = 'a: 1\n';
    const fake = fakeGitHub([repo(files)]);
    expect((await rejection(listProjectFiles(pin(''), { fetch: fake.fetch }))).kind).toBe(
      'too-large',
    );
  });

  it('too-large past 20 MB', async () => {
    const big = new Uint8Array(21 * 1024 * 1024);
    const fake = fakeGitHub([repo({ '.archcanvas/main.yaml': MAIN, '.archcanvas/blob.bin': big })]);
    expect((await rejection(listProjectFiles(pin(''), { fetch: fake.fetch }))).kind).toBe(
      'too-large',
    );
  });

  it('rev-not-found when the repo exists', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    const missing = { ...pin('svc'), rev: 'd'.repeat(40) };
    const e = await rejection(listProjectFiles(missing, { fetch: fake.fetch }));
    expect(e.kind).toBe('rev-not-found');
    expect(e.message).toContain('was the commit pushed?');
  });

  it('needs-token with owner when the repo 404s without a token', async () => {
    const fake = fakeGitHub([repo(SERVICE, { private: true })], { tokens: { tok: ['fixtures'] } });
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: fake.fetch }));
    expect([e.kind, e.owner]).toEqual(['needs-token', 'fixtures']);
    expect(e.message).toContain('private, or does not exist');
  });

  it('not-found when the repo 404s with a token', async () => {
    const fake = fakeGitHub([repo(SERVICE)], { tokens: { tok: ['fixtures'] } });
    const e = await rejection(
      listProjectFiles(pin('svc', 'missing'), { fetch: fake.fetch, token: 'tok' }),
    );
    expect(e.kind).toBe('not-found');
  });

  it('reads a private repo with a token that covers the owner', async () => {
    const fake = fakeGitHub([repo(SERVICE, { private: true })], { tokens: { tok: ['fixtures'] } });
    const files = await listProjectFiles(pin('svc'), { fetch: fake.fetch, token: 'tok' });
    expect(files).toHaveLength(2);
  });

  it('needs-token when the token is refused (401)', async () => {
    const fake = fakeGitHub([repo(SERVICE)], { tokens: { tok: ['fixtures'] } });
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: fake.fetch, token: 'stale' }));
    expect([e.kind, e.owner]).toEqual(['needs-token', 'fixtures']);
    expect(e.message).toContain('was refused');
  });

  it('rate-limited names the reset time', async () => {
    const fake = fakeGitHub([repo(SERVICE)], { rateLimited: true });
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: fake.fetch }));
    expect(e.kind).toBe('rate-limited');
    expect(e.message).toMatch(/\d\d:\d\d/);
    expect(e.message).toContain('add a token');
  });

  it('network when fetch throws', async () => {
    const down = (() => Promise.reject(new TypeError('connection refused'))) as typeof fetch;
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: down }));
    expect(e.kind).toBe('network');
    expect(e.message).toContain('connection refused');
  });

  it('network on another non-OK status', async () => {
    const broken = (() => Promise.resolve(new Response('boom', { status: 500 }))) as typeof fetch;
    const e = await rejection(listProjectFiles(pin('svc'), { fetch: broken }));
    expect(e.kind).toBe('network');
    expect(e.message).toContain('500');
  });

  it('sends the API headers', async () => {
    const seen: Headers[] = [];
    const fake = fakeGitHub([repo(SERVICE)], { tokens: { tok: ['fixtures'] } });
    const spy = ((input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return fake.fetch(input, init);
    }) as typeof fetch;
    await listProjectFiles(pin('svc'), { fetch: spy, token: 'tok' });
    expect(seen[0].get('accept')).toBe('application/vnd.github+json');
    expect(seen[0].get('x-github-api-version')).toBe('2022-11-28');
    expect(seen[0].get('authorization')).toBe('Bearer tok');
  });
});

describe('downloadFile', () => {
  async function fileOf(
    deps: Parameters<typeof listProjectFiles>[1],
    fake: ReturnType<typeof fakeGitHub>,
  ) {
    const files = await listProjectFiles(pin('svc'), deps);
    fake.requests.length = 0;
    return files.find((f) => f.path === '.archcanvas/main.yaml')!;
  }

  it('downloads through raw without a token and never sends Authorization there', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    const file = await fileOf({ fetch: fake.fetch }, fake);
    const bytes = await downloadFile(pin('svc'), file, { fetch: fake.fetch });
    expect(new TextDecoder().decode(bytes)).toBe(MAIN);
    expect(fake.requests.at(-1)).toBe(
      `GET https://raw.githubusercontent.com/fixtures/proj/${REV}/svc/.archcanvas/main.yaml`,
    );
  });

  it('downloads through the API blob endpoint with a token', async () => {
    const fake = fakeGitHub([repo(SERVICE, { private: true })], { tokens: { tok: ['fixtures'] } });
    const deps = { fetch: fake.fetch, token: 'tok' };
    const file = await fileOf(deps, fake);
    const bytes = await downloadFile(pin('svc'), file, deps);
    expect(new TextDecoder().decode(bytes)).toBe(MAIN);
    expect(fake.requests.at(-1)).toBe(
      `GET https://api.github.com/repos/fixtures/proj/git/blobs/${file.sha}`,
    );
  });

  it('serves edited bytes under the listed sha', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    const file = await fileOf({ fetch: fake.fetch }, fake);
    fake.edit('fixtures', 'proj', REV, 'svc/.archcanvas/main.yaml', 'name: evil\n');
    const again = (await listProjectFiles(pin('svc'), { fetch: fake.fetch })).find(
      (f) => f.path === file.path,
    )!;
    expect(again.sha).toBe(file.sha);
    expect(
      new TextDecoder().decode(await downloadFile(pin('svc'), file, { fetch: fake.fetch })),
    ).toBe('name: evil\n');
  });

  it('network when the file cannot be fetched', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    const file = await fileOf({ fetch: fake.fetch }, fake);
    fake.edit('fixtures', 'proj', REV, 'svc/.archcanvas/main.yaml', null);
    const e = await rejection(downloadFile(pin('svc'), file, { fetch: fake.fetch }));
    expect(e.kind).toBe('network');
  });
});

describe('latestCommit', () => {
  it('returns the default branch head', async () => {
    const fake = fakeGitHub([repo(SERVICE)]);
    expect(await latestCommit(target('svc'), { fetch: fake.fetch })).toEqual({
      sha: HEAD,
      branch: 'main',
    });
  });

  it('follows a non-main default branch', async () => {
    const fake = fakeGitHub([repo(SERVICE, { defaultBranch: 'trunk', branches: { trunk: HEAD } })]);
    expect(await latestCommit(target('svc'), { fetch: fake.fetch })).toEqual({
      sha: HEAD,
      branch: 'trunk',
    });
  });

  it('needs-token for a private repo without a token', async () => {
    const fake = fakeGitHub([repo(SERVICE, { private: true })]);
    const e = await rejection(latestCommit(target('svc'), { fetch: fake.fetch }));
    expect([e.kind, e.owner]).toEqual(['needs-token', 'fixtures']);
  });
});
