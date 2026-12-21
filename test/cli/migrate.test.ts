import { describe, it, expect, afterEach } from 'vitest';
import { chmodSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../../src-cli/run';
import { cliIo } from '../helpers/fixturePins';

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
});
