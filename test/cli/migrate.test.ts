import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../../src-cli/run';
import { cliIo } from '../helpers/fixturePins';

const OLD = '.archcanvas';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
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
});
