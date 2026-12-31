import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseCanvas } from '@/storage/yamlCodec';
import { run } from '../../src-cli/run';
import { cliIo, folderGitHub, pinYaml } from '../helpers/fixturePins';

const OLD = '.archcanvas';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(join(d, OLD), 0o755);
    } catch {
      // the folder is not there, or was never locked
    }
    rmSync(d, { recursive: true, force: true });
  }
});

function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-migrate-')));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
const MARKER = 'apiVersion: archcanvas/v1';
const parseYaml = (root: string) => parseCanvas(readFileSync(join(root, 'archcanvas/main.yaml'), 'utf8')) as { data: any };

describe('archcanvas migrate', () => {
  it('renames the folder and leaves other files byte-identical', async () => {
    const orders = 'apiVersion: v1\nid: orders\ntype: compute/service\n';
    const root = project({ [`${OLD}/main.yaml`]: 'apiVersion: v1\nproject:\n  name: x\n', [`${OLD}/orders.yaml`]: orders });
    const i = cliIo(root);
    expect(await run(['migrate', '--root', root], i)).toBe(0);
    expect(existsSync(join(root, OLD))).toBe(false);
    expect(read(root, 'archcanvas/orders.yaml')).toBe(orders);
    expect(i.out.join('')).toContain('archcanvas update');
  });

  it('replaces an existing apiVersion line and changes nothing else', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'apiVersion: v1\nproject:\n  name: x\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`${MARKER}\nproject:\n  name: x\n`);
  });

  it('inserts the marker first when there is no apiVersion line', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'project:\n  name: x\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`${MARKER}\nproject:\n  name: x\n`);
  });

  it('keeps a BOM and CRLF line endings', async () => {
    const root = project({ [`${OLD}/main.yaml`]: '\uFEFFproject:\r\n  name: x\r\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`\uFEFF${MARKER}\r\nproject:\r\n  name: x\r\n`);
  });

  it('keeps CRLF when it replaces the line', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'apiVersion: v1\r\nproject:\r\n  name: x\r\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`${MARKER}\r\nproject:\r\n  name: x\r\n`);
  });

  it('drops vendor/ and says so in the JSON result', async () => {
    const root = project({
      [`${OLD}/main.yaml`]: 'project:\n  name: x\n',
      [`${OLD}/vendor/github.com/o/r/0123456789abcdef0123456789abcdef01234567/main.yaml`]: 'x: 1\n',
    });
    const i = cliIo(root);
    expect(await run(['migrate', '--root', root, '--json'], i)).toBe(0);
    expect(existsSync(join(root, 'archcanvas/vendor'))).toBe(false);
    expect(JSON.parse(i.out.join('')).result).toEqual({ root, renamed: true, vendorRemoved: true });
  });

  it('refuses when archcanvas exists as a file, touching nothing', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'project:\n  name: x\n', archcanvas: 'in the way' });
    const i = cliIo(root);
    expect(await run(['migrate', '--root', root], i)).toBe(2);
    expect(i.err.join('')).toContain(join(root, 'archcanvas'));
    expect(read(root, 'archcanvas')).toBe('in the way');
    expect(read(root, `${OLD}/main.yaml`)).toBe('project:\n  name: x\n');
  });

  it('refuses when archcanvas exists as a folder', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'project:\n  name: x\n', 'archcanvas/other.yaml': 'a: 1\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(2);
    expect(existsSync(join(root, OLD, 'main.yaml'))).toBe(true);
  });

  it('says Already migrated. and exits 0 for a marked archcanvas/main.yaml', async () => {
    const root = project({ 'archcanvas/main.yaml': `${MARKER}\nproject:\n  name: x\n` });
    const i = cliIo(root);
    expect(await run(['migrate', '--root', root], i)).toBe(0);
    expect(i.out.join('')).toContain('Already migrated.');
  });

  it('exits 2 with project-not-found when there is nothing to migrate', async () => {
    const root = project({ 'README.md': 'x' });
    const i = cliIo(root);
    expect(await run(['migrate', '--json'], i)).toBe(2);
    expect(JSON.parse(i.out.join('')).error.code).toBe('project-not-found');
  });

  describe('a folder renamed by hand, whose main.yaml has no marker', () => {
    const UNMARKED = 'project:\n  name: x\n';
    const hint = (root: string) =>
      `; passed over ${join(root, 'archcanvas/main.yaml')}: it has no "apiVersion: archcanvas/v1" line`;

    it('names the file when walking up, and leaves it unmarked', async () => {
      const root = project({ 'archcanvas/main.yaml': UNMARKED, 'src/a.ts': '' });
      const i = cliIo(join(root, 'src'));
      expect(await run(['migrate'], i)).toBe(2);
      expect(i.err.join('')).toContain(hint(root));
      expect(read(root, 'archcanvas/main.yaml')).toBe(UNMARKED);
    });

    it('names the file at --root, and leaves it unmarked', async () => {
      const root = project({ 'archcanvas/main.yaml': UNMARKED });
      const i = cliIo(root);
      expect(await run(['migrate', '--root', root], i)).toBe(2);
      expect(i.err.join('')).toContain(hint(root));
      expect(read(root, 'archcanvas/main.yaml')).toBe(UNMARKED);
    });
  });

  it('runs upward from a subfolder', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'project:\n  name: x\n', 'src/a.ts': '' });
    expect(await run(['migrate'], cliIo(join(root, 'src')))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`${MARKER}\nproject:\n  name: x\n`);
  });

  it('does not follow a linked old folder', async () => {
    const root = project({ 'real/main.yaml': 'project:\n  name: x\n' });
    symlinkSync(join(root, 'real'), join(root, OLD));
    const i = cliIo(root);
    expect(await run(['migrate', '--root', root], i)).toBe(2);
    expect(existsSync(join(root, 'archcanvas'))).toBe(false);
  });

  it('inserts the marker after a leading --- and any directives, so the file stays one document', async () => {
    const root = project({ [`${OLD}/main.yaml`]: '%YAML 1.2\n---\nproject:\n  name: x\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`%YAML 1.2\n---\n${MARKER}\nproject:\n  name: x\n`);
  });

  it('inserts after --- and keeps a BOM and CRLF', async () => {
    const root = project({ [`${OLD}/main.yaml`]: '\uFEFF---\r\nproject:\r\n  name: x\r\n' });
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`\uFEFF---\r\n${MARKER}\r\nproject:\r\n  name: x\r\n`);
  });

  it('a failed edit leaves the old folder in place, and once the cause is gone a re-run succeeds', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'apiVersion: v1\nproject:\n  name: x\n' });
    chmodSync(join(root, OLD), 0o555);
    const failed = cliIo(root);
    const code = await run(['migrate', '--root', root], failed);
    if (process.getuid?.() === 0) return; // root ignores permission bits, so nothing fails
    expect(code).toBe(2);
    expect(read(root, `${OLD}/main.yaml`)).toBe('apiVersion: v1\nproject:\n  name: x\n');
    expect(existsSync(join(root, 'archcanvas'))).toBe(false);
    expect(existsSync(join(root, OLD))).toBe(true);
    chmodSync(join(root, OLD), 0o755);
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(`${MARKER}\nproject:\n  name: x\n`);
    expect(existsSync(join(root, OLD))).toBe(false);
  });

  it('reports the project folder as root when "Already migrated." is found by walking up', async () => {
    const root = project({ 'archcanvas/main.yaml': `${MARKER}\nproject:\n  name: x\n`, 'src/a.ts': '' });
    const i = cliIo(join(root, 'src'));
    expect(await run(['migrate', '--json'], i)).toBe(0);
    expect(JSON.parse(i.out.join('')).result).toEqual({ root, renamed: false, vendorRemoved: false });
  });

  it('names a linked old folder it passed over when nothing else is found', async () => {
    const root = project({ 'real/main.yaml': 'project:\n  name: x\n' });
    symlinkSync(join(root, 'real'), join(root, OLD));
    const i = cliIo(root);
    expect(await run(['migrate'], i)).toBe(2);
    expect(i.err.join('')).toContain(`passed over ${join(root, OLD)}: a symbolic link`);
  });

  it('never writes through a link planted at a temp-looking path', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'project:\n  name: x\n', 'outside/target.txt': 'untouched' });
    symlinkSync(join(root, 'outside/target.txt'), join(root, OLD, 'main.yaml.migrate-planted'));
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'outside/target.txt')).toBe('untouched');
    expect(read(root, 'archcanvas/main.yaml')).toBe(`${MARKER}\nproject:\n  name: x\n`);
  });

  it('deletes a temp file a crashed run left in the old folder, and keeps the main.yaml mode', async () => {
    const root = project({ [`${OLD}/main.yaml`]: 'project:\n  name: x\n', [`${OLD}/main.yaml.migrate-old`]: 'half' });
    chmodSync(join(root, OLD, 'main.yaml'), 0o640);
    expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
    expect(readdirSync(join(root, 'archcanvas')).sort()).toEqual(['main.yaml']);
    expect(statSync(join(root, 'archcanvas/main.yaml')).mode & 0o777).toBe(0o640);
  });

  describe('step 2: default: X becomes X\'s explicit list', () => {
    const HEAD = `${MARKER}\nproject:\n  name: x\n`;
    const svc = (id: string) => `  - { id: ${id}, type: compute/service }\n`;
    const PLAIN = [
      `${HEAD}trustLevels: [op, ext]\ndefault: host\nnodes:\n`,
      '  - { id: host, type: zone/host, trust: op }\n',
      '  - { id: net, type: zone/host, trust: ext, contains: [browser] }\n',
      '  - { id: rack, type: zone/host, contains: [db] }\n',
      svc('api'), svc('browser'), svc('db'),
    ].join('');

    const migrate = async (root: string, cwd = root) => {
      const io = cliIo(cwd);
      const code = await run(['migrate', '--root', root, '--json'], io);
      return { code, doc: JSON.parse(io.out.join('')), io };
    };
    const place = async (root: string, address: string, github = folderGitHub({})) => {
      const io = cliIo(root, github);
      expect(await run(['placement', address, '--root', root, '--json'], io)).toBe(0);
      return JSON.parse(io.out.join('')).result.zone as string;
    };

    it('plain project: the catch lists a non-zone node and a trustless zone, not a trusted zone', async () => {
      const root = project({ 'archcanvas/main.yaml': PLAIN });
      const { code, doc, io } = await migrate(root);
      expect(code).toBe(0);
      expect(doc.result).toEqual({ root, renamed: false, vendorRemoved: false, defaultZone: 'host', listed: ['rack', 'api'] });
      const text = read(root, 'archcanvas/main.yaml');
      expect(text).not.toContain('default:');
      expect(text).toMatch(/id: host[\s\S]*contains:\s*\n\s*- rack\n\s*- api/);
      expect(await place(root, 'main:api')).toBe('host');
      expect(await place(root, 'main:rack')).toBe('host/rack');
      expect(await place(root, 'main:db')).toBe('host/rack');
      expect(await place(root, 'main:browser')).toBe('net');
      expect(io.err.join('')).toBe('');
    });

    it('text names the zone, the count and the ids, and ends by pointing to validate', async () => {
      const root = project({ 'archcanvas/main.yaml': PLAIN });
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root], io)).toBe(0);
      const out = io.out.join('');
      expect(out).toContain('host');
      expect(out).toContain('2 nodes');
      expect(out).toContain('rack, api');
      expect(out.trimEnd().endsWith('Run `archcanvas validate`.')).toBe(true);
    });

    it('existing contains: keeps its items and skips an id already there', async () => {
      const root = project({
        'archcanvas/main.yaml': `${HEAD}default: host\nnodes:\n  - { id: host, type: zone/host, trust: op, contains: [api] }\n${svc('api')}${svc('web')}`,
      });
      const { doc } = await migrate(root);
      expect(doc.result.listed).toEqual(['web']);
      const { data } = parseYaml(root);
      expect(data.nodes[0].contains).toEqual(['api', 'web']);
    });

    it('empty catch: only the key goes', async () => {
      const root = project({
        'archcanvas/main.yaml': `${HEAD}default: host\nnodes:\n  - { id: host, type: zone/host, trust: op, contains: [api] }\n${svc('api')}`,
      });
      const { doc } = await migrate(root);
      expect(doc.result.listed).toEqual([]);
      expect(doc.result.defaultZone).toBe('host');
      expect(read(root, 'archcanvas/main.yaml')).not.toContain('default');
      expect(parseYaml(root).data.nodes[0].contains).toEqual(['api']);
    });

    it('unknown zone: the key goes and the text says it names no zone', async () => {
      const root = project({ 'archcanvas/main.yaml': `${HEAD}default: nope\nnodes:\n${svc('api')}` });
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root, '--json'], io)).toBe(0);
      const doc = JSON.parse(io.out.join(''));
      expect(doc.result.listed).toEqual([]);
      expect(read(root, 'archcanvas/main.yaml')).not.toContain('default');
      const t = cliIo(project({ 'archcanvas/main.yaml': `${HEAD}default: nope\nnodes:\n${svc('api')}` }));
      await run(['migrate', '--root', t.cwd], t);
      expect(t.out.join('')).toContain('names no zone');
    });

    it('a default naming a service, not a zone, names no zone either', async () => {
      const root = project({ 'archcanvas/main.yaml': `${HEAD}default: api\nnodes:\n${svc('api')}${svc('db')}` });
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root, '--json'], io)).toBe(0);
      const doc = JSON.parse(io.out.join(''));
      expect(doc.result.listed).toEqual([]);
      const body = read(root, 'archcanvas/main.yaml');
      expect(body).not.toContain('default');
      expect(body).not.toContain('contains');
      const t = cliIo(project({ 'archcanvas/main.yaml': `${HEAD}default: api\nnodes:\n${svc('api')}` }));
      await run(['migrate', '--root', t.cwd], t);
      expect(t.out.join('')).toContain('names no zone');
    });

    it('subsystem path: a ref node is caught, and the zone path inside the subsystem is unchanged', async () => {
      const root = project({
        'archcanvas/main.yaml': `${HEAD}trustLevels: [op]\ndefault: host\nnodes:\n  - { id: pay, ref: pay.yaml }\n  - { id: host, type: zone/host, trust: op }\n`,
        'archcanvas/pay.yaml': `apiVersion: v1\nid: pay\ntype: compute/service\nnodes:\n  - { id: rack, type: zone/host, contains: [w] }\n${svc('w')}`,
      });
      const { doc } = await migrate(root);
      expect(doc.result.listed).toEqual(['pay']);
      expect(await place(root, 'main:pay')).toBe('host');
      expect(await place(root, 'pay:w')).toBe('host/rack');
    });

    it('comments: exits 1, leaves the file byte-identical and names the zone and ids', async () => {
      const text = `${HEAD}default: host\nnodes:\n  # note\n  - { id: host, type: zone/host, trust: op }\n${svc('api')}`;
      const root = project({ 'archcanvas/main.yaml': text });
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root], io)).toBe(1);
      expect(read(root, 'archcanvas/main.yaml')).toBe(text);
      const out = io.out.join('') + io.err.join('');
      expect(out).toContain('host');
      expect(out).toContain('api');
    });

    it('a default zone inside a trustless top-level zone: that zone is not listed under it (no cycle)', async () => {
      const root = project({
        'archcanvas/main.yaml':
          `${HEAD}trustLevels: [op]\ndefault: host\nnodes:\n` +
          '  - { id: account, type: zone/host, contains: [host] }\n' +
          '  - { id: host, type: zone/host, trust: op }\n' +
          svc('api'),
      });
      const { code, doc } = await migrate(root);
      expect(code).toBe(0);
      expect(doc.result.listed).toEqual(['api']);
      expect(parseYaml(root).data.nodes.find((n: any) => n.id === 'host').contains).toEqual(['api']);
      const io = cliIo(root);
      await run(['validate', '--root', root, '--json'], io);
      expect(io.out.join('')).not.toContain('placement-conflict');
      expect(await place(root, 'main:account')).toBe('account');
      expect(await place(root, 'main:host')).toBe('account/host');
      expect(await place(root, 'main:api')).toBe('account/host');
    });

    it('a default zone held through two trustless zones: neither is listed', async () => {
      const root = project({
        'archcanvas/main.yaml':
          `${HEAD}trustLevels: [op]\ndefault: host\nnodes:\n` +
          '  - { id: outer, type: zone/host, contains: [mid] }\n' +
          '  - { id: mid, type: zone/host, contains: [host] }\n' +
          '  - { id: host, type: zone/host, trust: op }\n' +
          svc('api'),
      });
      const { doc } = await migrate(root);
      expect(doc.result.listed).toEqual(['api']);
    });

    it('a default that is null: the empty line goes, with plain wording', async () => {
      const root = project({ 'archcanvas/main.yaml': `${HEAD}default: null\nnodes:\n${svc('api')}` });
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root], io)).toBe(0);
      const out = io.out.join('');
      expect(out).toContain('Removed an empty `default:` line');
      expect(out).not.toContain('names no zone');
      expect(read(root, 'archcanvas/main.yaml')).not.toContain('default');
    });

    it('data the canonical form would change: exits 1, file byte-identical, ids printed, JSON says why', async () => {
      const text =
        `${HEAD}trustLevels: [op]\ndefault: host\nnodes:\n  - { id: host, type: zone/host, trust: op }\n` +
        '  - id: api\n    type: compute/service\n    args:\n      1: one\n      quota: 12345678901234567891\n';
      const root = project({ 'archcanvas/main.yaml': text });
      const { code, doc } = await migrate(root);
      expect(code).toBe(1);
      expect(read(root, 'archcanvas/main.yaml')).toBe(text);
      expect(doc.result.listed).toEqual(['api']);
      expect(doc.result.left).toEqual({ reason: 'would-change' });
      const io = cliIo(root);
      await run(['migrate', '--root', root], io);
      const out = io.out.join('') + io.err.join('');
      expect(out).toContain('api');
      expect(out).toContain('host');
    });

    it('comments, JSON: the ids to add stay in listed and left names the lines', async () => {
      const text = `${HEAD}default: host\nnodes:\n  # note\n  - { id: host, type: zone/host, trust: op }\n${svc('api')}`;
      const root = project({ 'archcanvas/main.yaml': text });
      const { code, doc } = await migrate(root);
      expect(code).toBe(1);
      expect(doc.result.listed).toEqual(['api']);
      expect(doc.result.left).toEqual({ reason: 'comments', lines: [6] });
      expect(read(root, 'archcanvas/main.yaml')).toBe(text);
    });

    it('a default only in a base is not this project\'s to migrate', async () => {
      const base = `${HEAD}default: host\nnodes:\n  - { id: host, type: zone/host, trust: op }\n${svc('api')}`;
      const own = `${MARKER}\nextends: app\nprojects: { app: ${pinYaml('temp', 'base')} }\n`;
      const root = project({ 'base/archcanvas/main.yaml': base, 'ext/archcanvas/main.yaml': own });
      const io = cliIo(join(root, 'ext'), folderGitHub({ temp: root }));
      expect(await run(['migrate', '--root', join(root, 'ext')], io)).toBe(0);
      expect(io.out.join('')).toContain('Already migrated.');
      expect(read(root, 'ext/archcanvas/main.yaml')).toBe(own);
    });

    it('both steps: an old-folder project is moved, marked and listed in one run', async () => {
      const root = project({
        [`${OLD}/main.yaml`]: PLAIN.replace(MARKER, 'apiVersion: v1'),
      });
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root, '--json'], io)).toBe(0);
      const doc = JSON.parse(io.out.join(''));
      expect(doc.result).toEqual({ root, renamed: true, vendorRemoved: false, defaultZone: 'host', listed: ['rack', 'api'] });
      expect(existsSync(join(root, OLD))).toBe(false);
      expect(read(root, 'archcanvas/main.yaml').startsWith(MARKER)).toBe(true);
      const t = cliIo(project({ [`${OLD}/main.yaml`]: PLAIN.replace(MARKER, 'apiVersion: v1') }));
      await run(['migrate', '--root', t.cwd], t);
      expect(t.out.join('')).toContain('Moved the project');
      expect(t.out.join('')).toContain('rack, api');
    });

    it('re-run: a second run says Already migrated.', async () => {
      const root = project({ 'archcanvas/main.yaml': PLAIN });
      expect(await run(['migrate', '--root', root], cliIo(root))).toBe(0);
      const io = cliIo(root);
      expect(await run(['migrate', '--root', root], io)).toBe(0);
      expect(io.out.join('')).toContain('Already migrated.');
    });

    describe('an extending project', () => {
      const BASE = `${HEAD}nodes:\n  - { id: host, type: zone/host, trust: op }\n${svc('api')}${svc('db')}`;
      const own = (body: string) => `${MARKER}\ntrustLevels: [op]\ndefault: host\nextends: app\nprojects: { app: ${pinYaml('temp', 'base')} }\n${body}`;
      const setup = (body: string, base = BASE) => {
        const dir = project({ 'base/archcanvas/main.yaml': base, 'ext/archcanvas/main.yaml': own(body) });
        return { dir, root: join(dir, 'ext'), github: folderGitHub({ temp: dir }) };
      };
      const go = async (root: string, github: ReturnType<typeof folderGitHub>) => {
        const io = cliIo(root, github);
        const code = await run(['migrate', '--root', root, '--json'], io);
        return { code, doc: JSON.parse(io.out.join('')) };
      };

      it('X is this project\'s own node (add: true): contains is a plain list', async () => {
        const dir = project({
          'base/archcanvas/main.yaml': `${HEAD}nodes:\n${svc('api')}`,
          'ext/archcanvas/main.yaml': `${MARKER}\ndefault: host\nextends: app\nprojects: { app: ${pinYaml('temp', 'base')} }\nnodes:\n  - { id: host, type: zone/host, add: true, trust: op }\n`,
        });
        const root = join(dir, 'ext');
        const github = folderGitHub({ temp: dir });
        const { doc } = await go(root, github);
        expect(doc.result.listed).toEqual(['api']);
        const text = read(dir, 'ext/archcanvas/main.yaml');
        expect(text).toMatch(/contains:\s*\n\s+- api/);
        expect(text).not.toContain('append');
        expect(text).not.toContain('default');
      });

      it('base zone, no entry: adds an entry with contains { append }', async () => {
        const { root, github, dir } = setup('');
        const { doc } = await go(root, github);
        expect(doc.result.listed).toEqual(['api', 'db']);
        const text = read(dir, 'ext/archcanvas/main.yaml');
        expect(text).toMatch(/id: host/);
        expect(text).toMatch(/append:\s*\n\s+- api\s*\n\s+- db/);
        expect(await place(root, 'main:api', github)).toBe('host');
      });

      it('base zone, entry with append: extends the append list', async () => {
        const { root, github, dir } = setup('nodes:\n  - { id: host, contains: { append: [x] } }\n  - { id: x, type: compute/service, add: true }\n');
        const { doc } = await go(root, github);
        expect(doc.result.listed).toEqual(['api', 'db']);
        expect(read(dir, 'ext/archcanvas/main.yaml')).toMatch(/append:\s*\n\s+- x\s*\n\s+- api\s*\n\s+- db/);
      });

      it('base zone, entry with a plain list: appends to the list', async () => {
        const { root, github, dir } = setup('nodes:\n  - { id: host, contains: [x] }\n  - { id: x, type: compute/service, add: true }\n');
        const { doc } = await go(root, github);
        expect(doc.result.listed).toEqual(['api', 'db']);
        const text = read(dir, 'ext/archcanvas/main.yaml');
        expect(text).toMatch(/contains:\s*\n\s+- x\s*\n\s+- api\s*\n\s+- db/);
        expect(text).not.toContain('append');
      });

      it('an unreadable base after the folder move: the output says the move is done and step 2 can be re-run', async () => {
        const dir = project({ [`ext/${OLD}/main.yaml`]: own('').replace(MARKER, 'apiVersion: v1') });
        const root = join(dir, 'ext');
        const io = cliIo(root, folderGitHub({}));
        const code = await run(['migrate', '--root', root], io);
        expect(code).not.toBe(0);
        expect(existsSync(join(root, OLD))).toBe(false);
        expect(existsSync(join(root, 'archcanvas/main.yaml'))).toBe(true);
        const out = io.out.join('') + io.err.join('');
        expect(out).toContain('Moved the project');
        expect(out).toContain('run migrate again');
        expect(out).toContain('wrote nothing');
      });

      it('a main.yaml that does not parse after the folder move: the output still reports the move', async () => {
        const dir = project({ [`ext/${OLD}/main.yaml`]: 'apiVersion: v1\ndefault: host\nnodes: [unclosed\n' });
        const root = join(dir, 'ext');
        const io = cliIo(root, folderGitHub({}));
        const code = await run(['migrate', '--root', root], io);
        expect(code).not.toBe(0);
        expect(existsSync(join(root, OLD))).toBe(false);
        const out = io.out.join('') + io.err.join('');
        expect(out).toContain('Moved the project');
        expect(out).toContain('Invalid YAML');
      });

      it('an unreadable base writes nothing and says to run migrate again', async () => {
        const dir = project({ 'ext/archcanvas/main.yaml': own('') });
        const root = join(dir, 'ext');
        const before = read(dir, 'ext/archcanvas/main.yaml');
        const io = cliIo(root, folderGitHub({}));
        expect(await run(['migrate', '--root', root], io)).toBe(2);
        expect(io.err.join('')).toContain('run migrate again');
        expect(read(dir, 'ext/archcanvas/main.yaml')).toBe(before);
      });
    });
  });
});

describe('migrate --postgres-stack', () => {
  const main = 'archcanvas/main.yaml';
  const original = `${MARKER}
nodes:
  - { id: db, type: data/database, args: { engine: MySQL, replicas: 2, version: '8', typo: true } }
  - { id: vectors, type: ai/vector-store, args: { engine: Pinecone, dimensions: 32, metric: typo } }
  - { id: cache, type: data/cache, args: { engine: Redis } }
edges:
  - { from: { node: db, port: replication-out }, to: { node: cache }, label: copy }
`;
  const args = ['migrate', '--postgres-stack', '--json'];
  it('previews, applies only retired bindings, then becomes a no-op', async () => {
    const root = project({ [main]: original });
    const preview = cliIo(root);
    expect(await run(args, preview)).toBe(1);
    expect(JSON.parse(preview.out.join('')).result.pending).toHaveLength(5);
    expect(read(root, main)).toBe(original);
    const apply = cliIo(root);
    expect(await run([...args, '--write'], apply)).toBe(0);
    expect(JSON.parse(apply.out.join('')).result.applied).toHaveLength(5);
    const data = parseYaml(root).data;
    expect(data.nodes.map((n: { args: object }) => n.args)).toEqual([{ typo: true }, { dimensions: 32, metric: 'typo' }, { engine: 'Redis' }]);
    expect(data.edges).toEqual([{ from: { node: 'db' }, to: { node: 'cache' }, label: 'copy' }]);
    const after = read(root, main);
    expect(await run([...args, '--write'], cliIo(root))).toBe(0);
    expect(read(root, main)).toBe(after);
  });

  it.each(['# preserve me\n', 'extra: 9007199254740993\n'])('skips unsafe YAML %s', async (extra) => {
    const root = project({ [main]: original + extra });
    const io = cliIo(root);
    expect(await run([...args, '--write'], io)).toBe(1);
    expect(JSON.parse(io.out.join('')).result.skipped.length).toBeGreaterThan(0);
    expect(read(root, main)).toBe(original + extra);
  });

  it('leaves read-only files untouched even when the parent directory is writable', async () => {
    const root = project({ [main]: original });
    chmodSync(join(root, main), 0o444);
    const io = cliIo(root);
    expect(await run([...args, '--write'], io)).toBe(1);
    expect(JSON.parse(io.out.join('')).result.skipped).toHaveLength(5);
    expect(read(root, main)).toBe(original);
  });

  it('edits a local argument while reporting inherited values and leaving the base intact', async () => {
    const base = `${MARKER}\nnodes:\n  - { id: db, type: data/database, args: { engine: MySQL } }\n`;
    const own = `${MARKER}\nextends: app\nprojects: { app: ${pinYaml('temp', 'base')} }\nnodes:\n  - { id: db, args: { version: '8', typo: true } }\n`;
    const dir = project({ ['base/' + main]: base, ['ext/' + main]: own });
    const io = cliIo(join(dir, 'ext'), folderGitHub({ temp: dir }));
    expect(await run([...args, '--write'], io)).toBe(1);
    const result = JSON.parse(io.out.join('')).result;
    expect(result.applied).toMatchObject([{ field: 'args.version' }]);
    expect(result.skipped).toMatchObject([{ field: 'args.engine', reason: expect.stringContaining('Inherited') }]);
    expect(read(dir, 'base/' + main)).toBe(base);
    expect(read(dir, 'ext/' + main)).not.toContain('version:');
    expect(read(dir, 'ext/' + main)).toContain('typo: true');
  });
});
