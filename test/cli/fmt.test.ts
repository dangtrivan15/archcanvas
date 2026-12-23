import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../../src-cli/run';
import { cliIo } from '../helpers/fixturePins';
import { parseCanvas, serializeCanvas } from '@/storage/yamlCodec';
import { PatchCanvas } from '@/types';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { memorySource } from '@/platform/projectSource';
import { createTestSession } from '../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) {
    chmodSync(join(d, 'archcanvas'), 0o755);
    rmSync(d, { recursive: true, force: true });
  }
});

function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-fmt-')));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');

/** Hand-written: a folded string, an inline map, and keys out of schema order. */
const HAND_MAIN = [
  'nodes:',
  '  - id: db',
  '    args: { engine: PostgreSQL }',
  '    type: data/database',
  '    description: >-',
  '      Run state, read and written',
  '      only by the API.',
  '  - id: svc',
  '    ref: svc.yaml',
  'project:',
  '  name: App',
  'apiVersion: archcanvas/v1',
  '',
].join('\n');
const SVC = serializeCanvas(parseCanvas('apiVersion: v1\nid: svc\ntype: compute/service\n').data);
const VENDOR = 'archcanvas/vendor/github.com/acme/core/0123456789abcdef0123456789abcdef01234567/archcanvas/main.yaml';

describe('archcanvas fmt', () => {
  it("rewrites a hand-written file exactly as the app saves it, leaves vendor/ alone, and a second run writes nothing", async () => {
    const root = project({
      'archcanvas/main.yaml': HAND_MAIN,
      'archcanvas/svc.yaml': SVC,
      [VENDOR]: HAND_MAIN,
    });
    const i = cliIo(root);
    expect(await run(['fmt', '--root', root], i)).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toBe(serializeCanvas(parseCanvas(HAND_MAIN).data));
    expect(read(root, 'archcanvas/svc.yaml')).toBe(SVC);
    expect(read(root, VENDOR)).toBe(HAND_MAIN);
    expect(i.out.join('')).toBe('formatted archcanvas/main.yaml\n1 formatted, 1 unchanged\n');

    const again = cliIo(root);
    expect(await run(['fmt', '--root', root], again)).toBe(0);
    expect(again.out.join('')).toBe('0 formatted, 2 unchanged\n');
  });

  it('leaves a file with comments as it is, lists their lines and exits 1; other files are still formatted', async () => {
    const commented = 'apiVersion: v1\n# why\nid: svc\ntype: compute/service # the API\n';
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN, 'archcanvas/svc.yaml': commented });
    const i = cliIo(root);
    expect(await run(['fmt', '--root', root], i)).toBe(1);
    expect(read(root, 'archcanvas/svc.yaml')).toBe(commented);
    expect(read(root, 'archcanvas/main.yaml')).toBe(serializeCanvas(parseCanvas(HAND_MAIN).data));
    expect(i.out.join('')).toBe(
      'formatted archcanvas/main.yaml\n' +
        "left archcanvas/svc.yaml: YAML comments at lines 2, 4. Move what a reader needs into a description (the canvas's, a node's or an entity's), or delete them, then run fmt again\n" +
        '1 formatted, 0 unchanged, 1 left\n',
    );
  });

  it('formats an extending project as patch files: entries without a type stay as they are', async () => {
    const main = [
      'extends: core',
      'projects:',
      '  core: { git: https://github.com/acme/core, rev: 0123456789abcdef0123456789abcdef01234567 }',
      'nodes:',
      '  - id: db',
      '    description: changed here',
      'apiVersion: archcanvas/v1',
      '',
    ].join('\n');
    const root = project({ 'archcanvas/main.yaml': main });
    const i = cliIo(root);
    expect(await run(['fmt', '--root', root], i)).toBe(0);
    const written = read(root, 'archcanvas/main.yaml');
    expect(written).toBe(serializeCanvas(parseCanvas(main, PatchCanvas).data, PatchCanvas));
    expect(parseCanvas(written, PatchCanvas).data.nodes).toEqual([{ id: 'db', description: 'changed here' }]);
  });

  it('lists a file that does not load and exits 1', async () => {
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN, 'archcanvas/svc.yaml': 'id: [unclosed\n' });
    const i = cliIo(root);
    expect(await run(['fmt', '--root', root], i)).toBe(1);
    expect(read(root, 'archcanvas/svc.yaml')).toBe('id: [unclosed\n');
    expect(i.out.join('')).toMatch(/^formatted archcanvas\/main\.yaml\nleft archcanvas\/svc\.yaml: .+\n1 formatted, 0 unchanged, 1 left\n$/);
  });

  it('a main.yaml that does not load is project-unloadable (exit 2)', async () => {
    const root = project({ 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nnodes: [unclosed\n' });
    const i = cliIo(root);
    expect(await run(['fmt', '--root', root], i)).toBe(2);
    expect(i.err.join('')).toContain('project-unloadable');
  });

  it('--json returns what was formatted, unchanged and left', async () => {
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN, 'archcanvas/svc.yaml': 'apiVersion: v1\n# why\nid: svc\ntype: compute/service\n' });
    const i = cliIo(root);
    expect(await run(['fmt', '--json', '--root', root], i)).toBe(1);
    expect(JSON.parse(i.out.join('')).result).toEqual({
      formatted: ['archcanvas/main.yaml'],
      unchanged: 0,
      left: [{ file: 'archcanvas/svc.yaml', reason: 'comments', lines: [2] }],
    });
  });

  it('writes what the app writes when it saves the same files, for a plain and an extending project', async () => {
    const PIN = '  core: { git: https://github.com/acme/core, rev: 0123456789abcdef0123456789abcdef01234567 }';
    const extending = {
      'archcanvas/main.yaml': ['apiVersion: archcanvas/v1', 'nodes:', '  - id: svc', '    ref: svc.yaml', '  - id: db', '    description: >-', '      changed', '      here', 'extends: core', 'projects:', PIN, ''].join('\n'),
      'archcanvas/svc.yaml': 'codeRefs: [src/svc, src/shared]\napiVersion: v1\n',
    };
    for (const files of [{ 'archcanvas/main.yaml': HAND_MAIN, 'archcanvas/svc.yaml': 'type: compute/service\nid: svc\n' }, extending]) {
      const viaFmt = project(files);
      expect(await run(['fmt', '--root', viaFmt], cliIo(viaFmt))).toBe(0);

      const viaApp = project(files);
      const fs = new NodeFileSystem(viaApp);
      await session.file.getState().openProject(memorySource(fs));
      for (const id of session.file.getState().project!.canvases.keys()) session.file.getState().markDirty(id);
      await session.file.getState().saveAll(fs);

      for (const file of Object.keys(files)) expect(read(viaFmt, file)).toBe(read(viaApp, file));
    }
  });

  it.each([
    ['a number beyond 2^53', 'x-big: 12345678901234567890\n'],
    ['a custom tag', 'x-t: !custom hello\n'],
    ['keys 1 and "1"', 'x-m: { 1: one, "1": uno }\n'],
    ['a non-string key', '? [a, b]\n: complex\n'],
  ])('leaves a file holding %s, which the canonical form would change', async (_what, extra) => {
    const text = HAND_MAIN + extra;
    const root = project({ 'archcanvas/main.yaml': text, 'archcanvas/svc.yaml': SVC });
    const i = cliIo(root);
    expect(await run(['fmt', '--json', '--root', root], i)).toBe(1);
    expect(read(root, 'archcanvas/main.yaml')).toBe(text);
    expect(JSON.parse(i.out.join('')).result.left).toEqual([{ file: 'archcanvas/main.yaml', reason: 'would-change' }]);
  });

  it('leaves a file with a byte that is not UTF-8', async () => {
    const root = project({ 'archcanvas/svc.yaml': SVC });
    const bytes = Buffer.concat([Buffer.from(HAND_MAIN + 'x-name: caf'), Buffer.from([0xe9]), Buffer.from('\n')]);
    writeFileSync(join(root, 'archcanvas/main.yaml'), bytes);
    expect(await run(['fmt', '--root', root], cliIo(root))).toBe(1);
    expect(readFileSync(join(root, 'archcanvas/main.yaml')).equals(bytes)).toBe(true);
  });

  it('still formats numbers the canonical form only respells (1.0, 0x1F, 0o14)', async () => {
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN + 'x-n: [1.0, 0x1F, 0o14]\n', 'archcanvas/svc.yaml': SVC });
    expect(await run(['fmt', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toContain('x-n:\n  - 1\n  - 31\n  - 12\n');
  });

  it('writes the file as it reads it, so a write that lands after the project loaded is kept', async () => {
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN, 'archcanvas/svc.yaml': SVC });
    const read0 = NodeFileSystem.prototype.readFile;
    // Fires on fmt's own read of main.yaml, after the project has loaded: the loader reads it
    // too, from inside fmt's run, so only the direct caller tells them apart (stack: this
    // function, the spy, then the caller).
    vi.spyOn(NodeFileSystem.prototype, 'readFile').mockImplementation(async function (this: NodeFileSystem, path: string) {
      const caller = (new Error().stack ?? '').split('\n')[3] ?? '';
      if (path === 'archcanvas/main.yaml' && caller.includes('commands/fmt')) {
        writeFileSync(join(root, path), HAND_MAIN + 'x-late: added\n');
      }
      return read0.call(this, path);
    });
    expect(await run(['fmt', '--root', root], cliIo(root))).toBe(0);
    expect(read(root, 'archcanvas/main.yaml')).toContain('x-late: added');
  });

  it('lists a referenced file it cannot read and exits 1', async () => {
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN, 'archcanvas/svc.yaml': SVC });
    chmodSync(join(root, 'archcanvas/svc.yaml'), 0o000);
    const i = cliIo(root);
    expect(await run(['fmt', '--json', '--root', root], i)).toBe(1);
    expect(JSON.parse(i.out.join('')).result.left).toEqual([
      expect.objectContaining({ file: 'archcanvas/svc.yaml', reason: 'unloadable' }),
    ]);
  });

  it('refuses to run in a downloaded copy under archcanvas/vendor/', async () => {
    const root = project({ 'archcanvas/main.yaml': HAND_MAIN, [VENDOR]: HAND_MAIN });
    const copy = join(root, dirname(dirname(VENDOR)));
    const i = cliIo(copy);
    expect(await run(['fmt', '--root', copy], i)).toBe(2);
    expect(read(root, VENDOR)).toBe(HAND_MAIN);
    expect(i.err.join('')).toContain('vendor');
  });
});
