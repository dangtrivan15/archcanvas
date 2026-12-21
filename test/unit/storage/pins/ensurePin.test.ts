import { describe, it, expect, beforeEach } from 'vitest';
import { ensurePin, MARKER, type EnsureDeps } from '@/storage/pins/ensurePin';
import { PinError, copyDir, describePin, type Pin } from '@/storage/pins/pin';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { LinkNotFollowedError } from '@/platform/pathGuard';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { readOnlyFileSystem } from '@/platform/readOnlyFileSystem';
import { fakeGitHub, type FakeGitHub } from '../../../helpers/fakeGitHub';

const REV = 'a'.repeat(40);
const MAIN = 'apiVersion: archcanvas/v1\nname: svc\n';
const pin: Pin = {
  name: 'svc',
  git: 'https://github.com/fixtures/proj',
  owner: 'fixtures',
  repo: 'proj',
  path: '',
  rev: REV,
};
const FILES = {
  'archcanvas/main.yaml': MAIN,
  'archcanvas/nodedefs/a.yaml': 'a: 1\n',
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

describe('ensurePin', () => {
  let root: InMemoryFileSystem;
  let fake: FakeGitHub;
  let deps: EnsureDeps;
  let writeOrder: string[];
  const copy = (p: string) => `${copyDir(pin)}/${p}`;

  function setup(files: Record<string, string | Uint8Array> = FILES, priv = false) {
    fake = fakeGitHub(
      [{ owner: 'fixtures', repo: 'proj', private: priv, commits: { [REV]: files } }],
      { tokens: { secret: ['fixtures'] } },
    );
    deps = { fetch: fake.fetch, tokenFor: async () => undefined };
  }

  beforeEach(() => {
    root = new InMemoryFileSystem('opened');
    writeOrder = [];
    const write = root.writeFile.bind(root);
    root.writeFile = async (path, content) => {
      writeOrder.push(path);
      return write(path, content);
    };
    setup();
  });

  it('downloads, writes the marker last and lists vendor/ in .gitignore', async () => {
    const fs = await ensurePin(root, pin, deps);
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
    expect(writeOrder.at(-1)).toBe(`${copyDir(pin)}/${MARKER}`);
    expect(await root.readFile('archcanvas/.gitignore')).toBe('vendor/\n');
  });

  it('appends vendor/ to an existing .gitignore once', async () => {
    root.seed({ 'archcanvas/.gitignore': 'foo\n' });
    await ensurePin(root, pin, deps);
    expect(await root.readFile('archcanvas/.gitignore')).toBe('foo\nvendor/\n');
    await root.deleteFile(copy(MARKER));
    await ensurePin(root, pin, deps);
    expect(await root.readFile('archcanvas/.gitignore')).toBe('foo\nvendor/\n');
  });

  it('a verified copy needs no network', async () => {
    await ensurePin(root, pin, deps);
    const before = fake.requests.length;
    await ensurePin(root, pin, deps);
    expect(fake.requests.length).toBe(before);
  });

  it('a copy without the marker is downloaded again, silently', async () => {
    await ensurePin(root, pin, deps);
    await root.deleteFile(copy(MARKER));
    const before = fake.requests.length;
    const notices: string[] = [];
    const fs = await ensurePin(root, pin, { ...deps, onNotice: (m) => notices.push(m) });
    expect(fake.requests.length).toBeGreaterThan(before);
    expect(notices).toEqual([]);
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
  });

  it.each(['changed', 'missing', 'extra'])('a %s file is replaced with one notice', async (how) => {
    await ensurePin(root, pin, deps);
    if (how === 'changed') await root.writeFile(copy('archcanvas/main.yaml'), 'name: edited\n');
    if (how === 'missing') await root.deleteFile(copy('archcanvas/nodedefs/a.yaml'));
    if (how === 'extra') await root.writeFile(copy('archcanvas/nodedefs/evil.yaml'), 'x: 1\n');
    const notices: string[] = [];
    const fs = await ensurePin(root, pin, { ...deps, onNotice: (m) => notices.push(m) });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(describePin(pin));
    expect(await root.exists(copy('archcanvas/nodedefs/evil.yaml'))).toBe(false);
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
    expect(await fs.readFile('archcanvas/nodedefs/a.yaml')).toBe('a: 1\n');
  });

  it('a damaged marker counts as a damaged copy', async () => {
    await ensurePin(root, pin, deps);
    await root.writeFile(copy(MARKER), 'not json');
    const notices: string[] = [];
    await ensurePin(root, pin, { ...deps, onNotice: (m) => notices.push(m) });
    expect(notices).toHaveLength(1);
  });

  it("a marker recorded for another pin is treated as a damaged copy", async () => {
    await ensurePin(root, pin, deps);
    const marker = JSON.parse(await root.readFile(copy(MARKER)));
    for (const swap of [
      { git: 'https://github.com/fixtures/other' },
      { rev: 'b'.repeat(40) },
      { path: 'elsewhere' },
    ]) {
      await root.writeFile(copy(MARKER), JSON.stringify({ ...marker, ...swap }));
      const notices: string[] = [];
      await ensurePin(root, pin, { ...deps, onNotice: (m) => notices.push(m) });
      expect(notices).toHaveLength(1);
    }
  });

  it('a pin that differs only in the case of owner or repo reuses the copy, silently', async () => {
    const upper: Pin = { ...pin, git: 'https://github.com/Fixtures/Proj', owner: 'Fixtures', repo: 'Proj' };
    expect(copyDir(upper)).toBe(copyDir(pin));
    await ensurePin(root, upper, deps);
    const before = fake.requests.length;
    const notices: string[] = [];
    for (const p of [pin, upper, pin]) await ensurePin(root, p, { ...deps, onNotice: (m) => notices.push(m) });
    expect(fake.requests.length).toBe(before);
    expect(notices).toEqual([]);
  });

  it('two runs on the same root at once both resolve and leave a verified copy', async () => {
    const [a, b] = await Promise.all([ensurePin(root, pin, deps), ensurePin(root, pin, deps)]);
    expect(await a.readFile('archcanvas/main.yaml')).toBe(MAIN);
    expect(await b.readFile('archcanvas/nodedefs/a.yaml')).toBe('a: 1\n');
    const notices: string[] = [];
    const before = fake.requests.length;
    await ensurePin(root, pin, { ...deps, onNotice: (m) => notices.push(m) });
    expect(notices).toEqual([]);
    expect(fake.requests.length).toBe(before);
  });

  it('a first download works on a real folder where the copy does not exist yet', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archcanvas-pin-'));
    try {
      const fs = await ensurePin(new NodeFileSystem(dir), pin, deps);
      expect(await fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
      const again = await ensurePin(new NodeFileSystem(dir), pin, deps);
      expect(await again.readFile('archcanvas/main.yaml')).toBe(MAIN);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('integrity: a byte that does not match the tree is refused and nothing is marked complete', async () => {
    fake.edit('fixtures', 'proj', REV, 'archcanvas/main.yaml', 'name: tampered\n');
    const err = await rejection(ensurePin(root, pin, deps));
    expect(err.kind).toBe('integrity');
    expect(await root.exists(copy(MARKER))).toBe(false);
  });

  it('a main.yaml without the identity line is no project, and says so', async () => {
    setup({ ...FILES, 'archcanvas/main.yaml': 'apiVersion: v1\nkind: ConfigMap\n' });
    const err = await rejection(ensurePin(root, pin, deps));
    expect(err.kind).toBe('path-not-found');
    expect(err.message).toContain('has no "apiVersion: archcanvas/v1" line');
    expect(await root.exists(copy(MARKER))).toBe(false);
  });

  it('refuses a file that is not UTF-8 as unsupported-entry', async () => {
    setup({ ...FILES, 'archcanvas/blob.bin': new Uint8Array([0xff, 0xfe, 0x00, 0xc3]) });
    const err = await rejection(ensurePin(root, pin, deps));
    expect(err.kind).toBe('unsupported-entry');
    expect(await root.exists(copy(MARKER))).toBe(false);
  });

  it('keeps a byte order mark so the copy still hashes to the commit', async () => {
    setup({ ...FILES, 'archcanvas/bom.yaml': '﻿a: 1\n' });
    await ensurePin(root, pin, deps);
    const before = fake.requests.length;
    const notices: string[] = [];
    await ensurePin(root, pin, { ...deps, onNotice: (m) => notices.push(m) });
    expect(fake.requests.length).toBe(before);
    expect(notices).toEqual([]);
  });

  it('write-failed when the root cannot be written', async () => {
    const ro = Object.assign(new InMemoryFileSystem(), {
      writeFile: () => Promise.reject(new Error('denied')),
    });
    const err = await rejection(ensurePin(ro, pin, deps));
    expect(err.kind).toBe('write-failed');
    expect(err.message).toBe(
      `${describePin(pin)}: could not write the downloaded copy to ${copyDir(pin)}: denied. Open the folder with write access.`,
    );
  });

  it('write-failed through a symbolic link names the link, without write-access advice', async () => {
    const linked = Object.assign(new InMemoryFileSystem(), {
      writeFile: () => Promise.reject(new LinkNotFollowedError('archcanvas/vendor')),
    });
    const err = await rejection(ensurePin(linked, pin, deps));
    expect(err.kind).toBe('write-failed');
    expect(err.message).toBe(
      `${describePin(pin)}: could not write the downloaded copy to ${copyDir(pin)}: archcanvas/vendor is a symbolic link, which ArchCanvas does not follow.`,
    );
  });

  it('passes GitHub client errors through untouched', async () => {
    fake = fakeGitHub([]);
    const err = await rejection(ensurePin(root, pin, { ...deps, fetch: fake.fetch }));
    expect(err.kind).toBe('needs-token');
  });

  it('onDownload fires on download, not on a verified copy', async () => {
    const seen: Pin[] = [];
    const withHook = { ...deps, onDownload: (p: Pin) => seen.push(p) };
    await ensurePin(root, pin, withHook);
    await ensurePin(root, pin, withHook);
    expect(seen).toEqual([pin]);
  });

  it('views are read-only', async () => {
    const fs = await ensurePin(root, pin, deps);
    await expect(fs.writeFile('archcanvas/x.yaml', '')).rejects.toThrow('A base project is read-only');
    await expect(fs.mkdir('archcanvas/x')).rejects.toThrow('A base project is read-only');
    await expect(fs.deleteFile('archcanvas/main.yaml')).rejects.toThrow('A base project is read-only');
    expect(fs.getName()).toBe('proj');
    expect(fs.getPath()).toBeNull();
    expect(await fs.listFilesRecursive('archcanvas')).toContain('archcanvas/main.yaml');
  });

  it('a view of a folder with a path is rooted at that folder', async () => {
    const nested = { ...pin, path: 'svc' };
    setup({ 'svc/archcanvas/main.yaml': MAIN });
    const fs = await ensurePin(root, nested, deps);
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
    expect(await root.exists(`${copyDir(nested)}/archcanvas/main.yaml`)).toBe(true);
  });

  it('uses the token for the owner, asking once per download', async () => {
    setup(FILES, true);
    const owners: string[] = [];
    const tokenFor = async (owner: string) => {
      owners.push(owner);
      return 'secret';
    };
    await ensurePin(root, pin, { ...deps, tokenFor });
    expect(owners).toEqual(['fixtures']);
    expect(await root.readFile(copy('archcanvas/main.yaml'))).toBe(MAIN);
  });
});

describe('ensurePin verify-only', () => {
  let root: InMemoryFileSystem;
  let fake: FakeGitHub;
  let deps: EnsureDeps;
  let writes: string[];
  const copy = (p: string) => `${copyDir(pin)}/${p}`;

  beforeEach(() => {
    root = new InMemoryFileSystem('opened');
    fake = fakeGitHub([{ owner: 'fixtures', repo: 'proj', commits: { [REV]: FILES } }]);
    deps = { fetch: fake.fetch, tokenFor: async () => undefined };
    writes = [];
    const write = root.writeFile.bind(root);
    root.writeFile = async (path, content) => {
      writes.push(path);
      return write(path, content);
    };
  });

  it('returns the view of an intact copy without a request or a write', async () => {
    await ensurePin(root, pin, deps);
    const requests = fake.requests.length;
    writes.length = 0;
    const fs = await ensurePin(readOnlyFileSystem(root), pin, { ...deps, mayDownload: false });
    expect(await fs.readFile('archcanvas/main.yaml')).toBe(MAIN);
    expect(fake.requests.length).toBe(requests);
    expect(writes).toEqual([]);
  });

  it('an absent copy is not-saved, with no request and no write', async () => {
    const err = await rejection(ensurePin(readOnlyFileSystem(root), pin, { ...deps, mayDownload: false }));
    expect(err.kind).toBe('not-saved');
    expect(fake.requests.length).toBe(0);
    expect(writes).toEqual([]);
  });

  it('a damaged copy is not-saved, with no request, no write and no notice', async () => {
    await ensurePin(root, pin, deps);
    await root.writeFile(copy('archcanvas/main.yaml'), 'name: edited\n');
    const requests = fake.requests.length;
    writes.length = 0;
    const notices: string[] = [];
    const err = await rejection(
      ensurePin(readOnlyFileSystem(root), pin, { ...deps, mayDownload: false, onNotice: (m) => notices.push(m) }),
    );
    expect(err.kind).toBe('not-saved');
    expect(fake.requests.length).toBe(requests);
    expect(writes).toEqual([]);
    expect(notices).toEqual([]);
  });
});
