import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, COMMANDS, type CliIo, type CommandSpec } from '../../src-cli/run';

let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-cli-')));
  mkdirSync(join(tmp, 'archcanvas'));
  writeProjectFile(
    join(tmp, 'archcanvas', 'main.yaml'),
    'project:\n  name: T\nnodes:\n  - id: svc\n    type: compute/function\n',
  );
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function makeIo(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd };
  return { io, out: () => out.join(''), err: () => err.join('') };
}

describe('run', () => {
  it('version --json prints the envelope', async () => {
    const t = makeIo(tmp);
    expect(await run(['version', '--json'], t.io)).toBe(0);
    const doc = JSON.parse(t.out());
    expect(doc.result.formats).toEqual({ canvas: ['v0', 'v1'], layout: ['v1'] });
    expect(doc.result.json).toBe('v1');
  });

  it('unknown command exits 2 with an error envelope under --json', async () => {
    const t = makeIo(tmp);
    expect(await run(['nope', '--json'], t.io)).toBe(2);
    expect(JSON.parse(t.out()).error.code).toBe('usage');
  });

  it('--help lists the commands', async () => {
    const t = makeIo(tmp);
    expect(await run(['--help'], t.io)).toBe(0);
    expect(t.out()).toContain('validate');
    expect(t.out()).toContain('version');
  });

  it('finds the root upward from a nested cwd', async () => {
    const nested = join(tmp, 'a', 'b');
    mkdirSync(nested, { recursive: true });
    const t = makeIo(nested);
    expect(await run(['validate', '--json'], t.io)).toBe(0);
    expect(JSON.parse(t.out()).root).toBe(tmp);
  });

  it('--root given as the archcanvas folder resolves to its parent', async () => {
    const t = makeIo(tmp);
    expect(await run(['validate', '--json', '--root', join(tmp, 'archcanvas')], t.io)).toBe(0);
    expect(JSON.parse(t.out()).root).toBe(tmp);
  });

  it('no archcanvas at the root exits 2 project-not-found', async () => {
    const empty = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-cli-empty-')));
    try {
      const t = makeIo(empty);
      expect(await run(['validate', '--json', '--root', empty], t.io)).toBe(2);
      expect(JSON.parse(t.out()).error.code).toBe('project-not-found');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('validate --json on a minimal project exits 0', async () => {
    const t = makeIo(tmp);
    expect(await run(['validate', '--json'], t.io)).toBe(0);
    const { result } = JSON.parse(t.out());
    expect(Array.isArray(result.findings)).toBe(true);
    expect(Object.keys(result.summary).sort()).toEqual(['critical', 'error', 'info', 'warning']);
  });

  it('console output from core goes to stderr', async () => {
    const noisy: CommandSpec = {
      name: 'noisy',
      summary: 'test',
      flags: [],
      positionals: { min: 0, max: 0 },
      async run() {
        console.log('noise');
        console.warn('noise');
        return { result: { ok: true }, text: 'ok', exitCode: 0 };
      },
    };
    const t = makeIo(tmp);
    expect(await run(['noisy', '--json'], t.io, [...COMMANDS, noisy])).toBe(0);
    expect(JSON.parse(t.out())).toMatchObject({ result: { ok: true } });
    expect(t.err()).toContain('noise');
    expect(t.out()).not.toContain('noise');
  });

  it('no command: text help on stdout and exit 2', async () => {
    const t = makeIo(tmp);
    expect(await run([], t.io)).toBe(2);
    expect(t.out()).toContain('Usage: archcanvas');
  });

  it('no command under --json: a usage error envelope and exit 2', async () => {
    const t = makeIo(tmp);
    expect(await run(['--json'], t.io)).toBe(2);
    const doc = JSON.parse(t.out());
    expect(doc.error.code).toBe('usage');
    expect(doc).not.toHaveProperty('result');
  });

  it.each([[['validate', '--help', '--json']], [['--help', '--json']]])('%j: the usage text in result, exit 0', async (argv) => {
    const t = makeIo(tmp);
    expect(await run(argv, t.io)).toBe(0);
    const doc = JSON.parse(t.out());
    expect(doc.result.usage).toContain('Usage: archcanvas');
    expect(doc.result.usage).toContain('validate');
  });

  it('a bad flag value names the command in the envelope', async () => {
    const t = makeIo(tmp);
    expect(await run(['validate', '--fail-on', 'bogus', '--json'], t.io)).toBe(2);
    const doc = JSON.parse(t.out());
    expect(doc.command).toBe('validate');
    expect(doc.error.code).toBe('usage');
  });

  it('a command flag before the command works end to end', async () => {
    const t = makeIo(tmp);
    // The project's invalid-arg warning trips the lowered threshold.
    expect(await run(['--fail-on', 'warning', 'validate', '--json'], t.io)).toBe(1);
    const doc = JSON.parse(t.out());
    expect(doc.command).toBe('validate');
    expect(doc.result.summary.warning).toBeGreaterThan(0);
  });

  it('the envelope omits root when no project was resolved', async () => {
    for (const argv of [['--json'], ['version', '--json'], ['nope', '--json']]) {
      const t = makeIo(tmp);
      await run(argv, t.io);
      expect(JSON.parse(t.out())).not.toHaveProperty('root');
    }
    const t = makeIo(tmp);
    await run(['validate', '--json'], t.io);
    expect(JSON.parse(t.out()).root).toBe(tmp);
  });
});
