import { describe, it, expect, afterEach, vi } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';
import { cliToken, ghAuthTokenFromCli } from '../../src-cli/token';
import { FIXTURE_REV, cliIo, copyFixtureGroup, fixtureGitHub, folderGitHub } from '../helpers/fixturePins';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temp copy of a fixture group, removed after the test. */
function group(name: string): string {
  const dir = copyFixtureGroup(name);
  dirs.push(dir);
  return dir;
}

async function json(cmd: string, root: string, io: CliIo & { out: string[] } = cliIo(root), extra: string[] = []) {
  const code = await run([cmd, '--json', '--root', root, ...extra], io);
  return { code, doc: JSON.parse(io.out.join('')) };
}

interface Finding {
  id: string;
  severity: string;
  message: string;
  address?: string;
}
type ValidateDoc = { result: { findings: Finding[] } };

/** The copy of `fixtures/<repo>`'s `path` inside the opened project. */
const copyOf = (root: string, repo: string, path: string) =>
  join(root, '.archcanvas/vendor/github.com/fixtures', repo, FIXTURE_REV, path);

/** Replaces exactly one occurrence of `from` in a file. */
function rewrite(file: string, from: string | RegExp, to: string): void {
  const text = readFileSync(file, 'utf8');
  const next = text.replace(from, to);
  expect(next, `no match in ${file}`).not.toBe(text);
  writeFileSync(file, next);
}

const NOTICE =
  'https://github.com/fixtures/extends@0123456/base: the downloaded copy was changed or incomplete, so it was downloaded again\n';

describe('the CLI resolves pins', () => {
  it('validates an extending project through downloaded copies', async () => {
    const root = join(group('extends'), 'cluster');
    const fake = fixtureGitHub();
    const io = cliIo(root, fake);
    const { code, doc } = await json('validate', root, io);
    expect(code).toBe(0);
    expect(doc.result.summary.error).toBe(0);
    // No token: file contents come from the raw host.
    expect(fake.requests).toContain(
      `GET https://raw.githubusercontent.com/fixtures/extends/${FIXTURE_REV}/base/.archcanvas/main.yaml`,
    );
    expect(io.err).toEqual([]);
  });

  it('writes vendor/ and .archcanvas/.gitignore', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    await json('validate', root);
    const copy = copyOf(root, 'extends', 'base');
    expect(readFileSync(join(copy, '.archcanvas/main.yaml'), 'utf8')).toBe(
      readFileSync(join(dir, 'base/.archcanvas/main.yaml'), 'utf8'),
    );
    expect(existsSync(join(copy, '.archcanvas/.complete'))).toBe(true);
    expect(readFileSync(join(root, '.archcanvas/.gitignore'), 'utf8').split('\n')).toContain('vendor/');
  });

  it('a second run makes no requests', async () => {
    const root = join(group('extends'), 'cluster');
    await json('validate', root);
    const fake = fixtureGitHub();
    const io = cliIo(root, fake);
    const { code, doc } = await json('validate', root, io);
    expect(code).toBe(0);
    expect(fake.requests).toEqual([]);
    expect(io.err).toEqual([]);
    // The copy and .gitignore are not the project's own files: nothing reports them.
    expect(JSON.stringify(doc.result.findings)).not.toMatch(/vendor|\.gitignore|\.complete/);
  });

  it('an edited copy is downloaded again with one stderr line', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    await json('validate', root);
    const main = join(copyOf(root, 'extends', 'base'), '.archcanvas/main.yaml');
    writeFileSync(main, 'apiVersion: v1\nproject: { name: Edited }\nnodes: []\n');

    const fake = fixtureGitHub();
    const io = cliIo(root, fake);
    const { code } = await json('validate', root, io);
    expect(code).toBe(0);
    expect(io.err).toEqual([NOTICE]);
    expect(fake.requests.length).toBeGreaterThan(0);
    expect(readFileSync(main, 'utf8')).toBe(readFileSync(join(dir, 'base/.archcanvas/main.yaml'), 'utf8'));
  });

  it('old path entry: exit 2, base-unloadable, migration message', async () => {
    const root = join(group('extends'), 'cluster');
    rewrite(join(root, '.archcanvas/main.yaml'), /\{ app: \{[^}]*\} \}/, '{ app: { path: ../base } }');
    const fake = fixtureGitHub();
    const { code, doc } = await json('validate', root, cliIo(root, fake));
    expect(code).toBe(2);
    expect(doc.error.code).toBe('base-unloadable');
    expect(doc.error.message).toContain('projects are git pins now');
    expect(fake.requests).toEqual([]);
    expect(existsSync(join(root, '.archcanvas/vendor'))).toBe(false);
  });

  it('private repo without a token: base-unreachable naming the owner', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    const { code, doc } = await json('validate', root, cliIo(root, folderGitHub({ extends: dir }, { private: true })));
    expect(code).toBe(2);
    expect(doc.error.code).toBe('base-unreachable');
    expect(doc.error.message).toContain('add a token for fixtures');
    expect(doc.error.message).toContain('GH_TOKEN');
  });

  it('a rate-limited run names where the CLI looks for a token', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    const { code, doc } = await json('validate', root, cliIo(root, folderGitHub({ extends: dir }, { rateLimited: true })));
    expect(code).toBe(2);
    expect(doc.error.code).toBe('base-unreachable');
    expect(doc.error.message).toContain('rate limit');
    expect(doc.error.message).toContain('GH_TOKEN');
  });

  // The fetcher's messages name only the problem; the CLI adds where it looks for a token. These pin the
  // wording the CLI has printed since pins shipped.
  const SOURCES = '(the CLI reads a token from GH_TOKEN, GITHUB_TOKEN or `gh auth token`)';

  it('private repo: the CLI says how to add a token, word for word', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    const { doc } = await json('validate', root, cliIo(root, folderGitHub({ extends: dir }, { private: true })));
    expect(doc.error.message).toContain(
      `https://github.com/fixtures/extends is private, or does not exist; if it is private, add a token for fixtures ${SOURCES}`,
    );
  });

  it('rate limit: the CLI offers a token, word for word', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    const { doc } = await json('validate', root, cliIo(root, folderGitHub({ extends: dir }, { rateLimited: true })));
    expect(doc.error.message).toMatch(/GitHub rate limit reached; try again after (\d\d:\d\d|later), or add a token \(the CLI reads/);
    expect(doc.error.message).toContain(SOURCES);
  });

  it('a refused token: the CLI says to check it, word for word', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    const fake = folderGitHub({ extends: dir }, { private: true, tokens: { t: ['fixtures'] } });
    const { code, doc } = await json('validate', root, { ...cliIo(root, fake), env: { GH_TOKEN: 'stale' } });
    expect(code).toBe(2);
    expect(doc.error.message).toContain(`the token for fixtures was refused; check it or create a new one ${SOURCES}`);
  });

  it('GH_TOKEN reaches the private repo', async () => {
    const dir = group('extends');
    const root = join(dir, 'cluster');
    const fake = folderGitHub({ extends: dir }, { private: true, tokens: { t: ['fixtures'] } });
    const { code, doc } = await json('validate', root, { ...cliIo(root, fake), env: { GH_TOKEN: 't' } });
    expect(code).toBe(0);
    expect(doc.result.summary.error).toBe(0);
    // With a token, file contents come from the blob API; the raw host never sees it.
    expect(fake.requests.filter((r) => r.includes('raw.githubusercontent.com'))).toEqual([]);
    expect(fake.requests.some((r) => r.includes('/git/blobs/'))).toBe(true);
  });

  it('the token is looked up once per run and used for every pin', async () => {
    const dir = group('extends-chain');
    const root = join(dir, 'onprem');
    const fake = folderGitHub({ 'extends-chain': dir }, { private: true, tokens: { t: ['fixtures'] } });
    const ghAuthToken = vi.fn(async () => 't');
    const { doc } = await json('validate', root, { ...cliIo(root, fake), ghAuthToken });
    expect(doc.result.summary.error).toBe(0);
    expect(existsSync(copyOf(root, 'extends-chain', 'cloud'))).toBe(true);
    expect(existsSync(copyOf(root, 'extends-chain', 'core'))).toBe(true);
    expect(ghAuthToken).toHaveBeenCalledTimes(1);
  });

  it('a malformed link entry fails validate', async () => {
    const root = join(group('linked'), 'downstream');
    rewrite(
      join(root, '.archcanvas/main.yaml'),
      `  upstream:\n    git: https://github.com/fixtures/linked\n    rev: ${FIXTURE_REV}\n    path: upstream\n`,
      '  upstream:\n    path: ../upstream\n',
    );
    const { code, doc } = await json('validate', root);
    expect(code).toBe(1);
    // Both stand-ins that link to upstream.
    const invalid = (doc as ValidateDoc).result.findings.filter((f) => f.id === 'link-project-invalid');
    expect(invalid.map((f) => [f.address, f.severity])).toEqual([
      ['main:up-missing', 'error'],
      ['main:up-worker', 'error'],
    ]);
    expect(invalid[0].message).toContain('projects are git pins now');
  });

  it('a link pin that cannot be downloaded is info, error with --require-projects', async () => {
    const root = join(group('linked'), 'downstream');
    const link = (doc: ValidateDoc, id: string) =>
      doc.result.findings.find((f) => f.address === `main:${id}` && f.id.startsWith('link-'));
    const gone = (doc: ValidateDoc) => link(doc, 'gone-node');

    const plain = await json('validate', root);
    expect(gone(plain.doc)).toMatchObject({ id: 'link-project-unreachable', severity: 'info' });
    expect(gone(plain.doc)?.message).toContain('nowhere is not a folder in https://github.com/fixtures/linked');
    expect(link(plain.doc, 'up-worker')).toBeUndefined();

    const strict = await json('validate', root, cliIo(root), ['--require-projects']);
    expect(gone(strict.doc)).toMatchObject({ id: 'link-project-unreachable', severity: 'error' });
  });

  it('cycle fixtures still give extends-cycle', async () => {
    const dir = group('extends-chain');
    for (const name of ['cycle-a', 'self-loop']) {
      const { code, doc } = await json('validate', join(dir, name));
      expect([name, code, doc.error.code]).toEqual([name, 2, 'extends-cycle']);
    }
  });
});

describe('tokens', () => {
  it('cliToken order: GH_TOKEN, GITHUB_TOKEN, gh auth token', async () => {
    const gh = vi.fn(async () => 'from-gh');
    expect(await cliToken({ GH_TOKEN: 'a', GITHUB_TOKEN: 'b' }, gh)).toBe('a');
    expect(await cliToken({ GITHUB_TOKEN: 'b' }, gh)).toBe('b');
    expect(gh).not.toHaveBeenCalled();
    expect(await cliToken({}, gh)).toBe('from-gh');
    expect(await cliToken({ GH_TOKEN: '', GITHUB_TOKEN: ' ' }, gh)).toBe('from-gh');
    expect(await cliToken({}, async () => undefined)).toBeUndefined();
  });

  describe('ghAuthTokenFromCli', () => {
    const savedPath = process.env.PATH;
    afterEach(() => {
      process.env.PATH = savedPath;
      vi.useRealTimers();
    });

    /** Puts a `gh` that runs `script` first on PATH, and nothing else. */
    function fakeGh(script: string | null): void {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-gh-')));
      dirs.push(dir);
      if (script !== null) {
        writeFileSync(join(dir, 'gh'), `#!/bin/sh\n${script}\n`);
        chmodSync(join(dir, 'gh'), 0o755);
      }
      process.env.PATH = dir;
    }

    it("prints gh's token, trimmed", async () => {
      fakeGh('[ "$*" = "auth token --hostname github.com" ] || exit 3\necho "  gho_abc  "');
      expect(await ghAuthTokenFromCli()).toBe('gho_abc');
    });

    it('no gh installed: undefined', async () => {
      fakeGh(null);
      expect(await ghAuthTokenFromCli()).toBeUndefined();
    });

    it('gh not logged in: undefined', async () => {
      fakeGh('echo "You are not logged into any GitHub hosts." >&2\nexit 1');
      expect(await ghAuthTokenFromCli()).toBeUndefined();
    });

    it('gh that does not answer within 5 s: undefined', async () => {
      fakeGh('exec /bin/sleep 30');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const token = ghAuthTokenFromCli();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await token).toBeUndefined();
    });
  });
});
