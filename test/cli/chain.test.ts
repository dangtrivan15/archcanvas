import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { ProjectLoadError } from '@/storage/fileResolver';

const CHAIN = resolve(__dirname, '../fixtures/format-v1/extends-chain');
let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-chain-')));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function json(cmd: string, argv: string[], cwd = tmp) {
  const out: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: () => {}, cwd };
  const code = await run([cmd, '--json', ...argv], io);
  return { code, doc: JSON.parse(out.join('')) };
}

const entry = (doc: any, key: string) => doc.result.types.find((t: any) => t.key === key);

describe('extending projects: inherited type definitions', () => {
  it('catalog on cloud lists the base custom type with source base', async () => {
    const { code, doc } = await json('catalog', ['--root', join(CHAIN, 'cloud')]);
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger')).toMatchObject({ source: 'base', version: '1.0.0', displayName: 'Core Ledger' });
    expect(entry(doc, 'compute/service').source).toBe('builtin');
  });

  it('validate on cloud sees the inherited type: no unknown-node-type finding', async () => {
    const { doc } = await json('validate', ['--root', join(CHAIN, 'cloud')]);
    expect(doc.result.findings.map((f: any) => f.id)).not.toContain('unknown-node-type');
  });

  it('catalog reaches the type through two bases (onprem -> cloud -> core)', async () => {
    const { doc } = await json('catalog', ['--root', join(CHAIN, 'onprem')]);
    expect(entry(doc, 'acme/ledger').source).toBe('base');
  });

  it('an override in the extending project wins and reports source project', async () => {
    const { code, doc } = await json('catalog', ['--root', join(CHAIN, 'cloud-override')]);
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger')).toMatchObject({ source: 'project', version: '3.0.0' });
  });

  it('--project redirects a base for the whole chain, types included', async () => {
    const { doc } = await json('catalog', ['--root', join(CHAIN, 'onprem'), '--project', `core=${join(CHAIN, 'core-fork')}`]);
    expect(entry(doc, 'acme/ledger')).toMatchObject({ source: 'base', version: '2.0.0' });
  });

  it("a base's type-definition problems are one info finding that names the base", async () => {
    cpSync(join(CHAIN, 'core'), join(tmp, 'core'), { recursive: true });
    writeFileSync(join(tmp, 'core', '.archcanvas', 'nodedefs', 'bad.yaml'), 'not: a nodedef\n');
    writeFileSync(join(tmp, 'core', '.archcanvas', 'nodedefs', 'worse.yaml'), ':::{{ not yaml');
    cpSync(join(CHAIN, 'cloud'), join(tmp, 'cloud'), { recursive: true });
    const { code, doc } = await json('validate', ['--root', join(tmp, 'cloud')]);
    const about = doc.result.findings.filter((f: any) => f.project === 'core');
    expect(about).toEqual([
      {
        id: 'file-invalid',
        severity: 'info',
        project: 'core',
        message: "Base project 'core' has 2 type-definition problems; types it defines may be missing. Run validate in that project.",
      },
    ]);
    // The base's own files are its CI's job: they are not listed one by one.
    expect(JSON.stringify(doc.result.findings)).not.toContain('bad.yaml');
    expect(code).toBe(0);
  });

  it('a base whose nodedefs cannot load is skipped, not fatal', async () => {
    cpSync(join(CHAIN, 'core'), join(tmp, 'core'), { recursive: true });
    cpSync(join(CHAIN, 'cloud'), join(tmp, 'cloud'), { recursive: true });
    rmSync(join(tmp, 'core', '.archcanvas', 'nodedefs', 'ledger.yaml'));
    writeFileSync(join(tmp, 'core', '.archcanvas', 'nodedefs', 'ledger.yaml'), ':::{{ not yaml');
    const { code, doc } = await json('catalog', ['--root', join(tmp, 'cloud')]);
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger')).toBeUndefined();
  });
});

describe('extending projects: base errors exit 2 on every project-loading command', () => {
  const cases: [string, string, string][] = [
    ['dangling', 'base-unreachable', 'validate'],
    ['dangling', 'base-unreachable', 'catalog'],
    ['cycle-a', 'extends-cycle', 'validate'],
    ['cycle-a', 'extends-cycle', 'catalog'],
    ['ext-broken', 'base-unloadable', 'validate'],
    ['ext-broken', 'base-unloadable', 'catalog'],
  ];
  it.each(cases)('%s -> %s under %s', async (fixture, code, cmd) => {
    const r = await json(cmd, ['--root', join(CHAIN, fixture)]);
    expect(r.code).toBe(2);
    expect(r.doc.error.code).toBe(code);
    expect(r.doc.command).toBe(cmd);
    expect(r.doc.result).toBeUndefined();
  });

  it('commands that need no project do not resolve one', async () => {
    const r = await json('guide', [], join(CHAIN, 'dangling'));
    expect(r.code).toBe(0);
    const v = await json('version', [], join(CHAIN, 'dangling'));
    expect(v.code).toBe(0);
  });
});

describe('opener', () => {
  it('a project that extends itself through a symlink is extends-cycle', async () => {
    const me = join(tmp, 'me');
    mkdirSync(join(me, '.archcanvas'), { recursive: true });
    writeFileSync(
      join(me, '.archcanvas', 'main.yaml'),
      'apiVersion: v1\nextends: me\nprojects: { me: { path: ./loop } }\nproject: { name: Me }\n',
    );
    symlinkSync('.', join(me, 'loop'));
    const r = await json('validate', ['--root', me]);
    expect(r.code).toBe(2);
    expect(r.doc.error.code).toBe('extends-cycle');
  });

  it('resolves project paths with spaces and unicode', async () => {
    const dir = join(tmp, 'proj ä b');
    cpSync(join(CHAIN, 'core'), join(dir, 'core'), { recursive: true });
    cpSync(join(CHAIN, 'cloud'), join(dir, 'cloud'), { recursive: true });
    const { code, doc } = await json('catalog', ['--root', join(dir, 'cloud')]);
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger').source).toBe('base');
  });

  it('a folder without .archcanvas/main.yaml is unreachable', async () => {
    mkdirSync(join(tmp, 'empty'));
    mkdirSync(join(tmp, 'ext', '.archcanvas'), { recursive: true });
    writeFileSync(
      join(tmp, 'ext', '.archcanvas', 'main.yaml'),
      'apiVersion: v1\nextends: b\nprojects:\n  b: { path: ../empty }\n',
    );
    const r = await json('validate', ['--root', join(tmp, 'ext')]);
    expect(r.code).toBe(2);
    expect(r.doc.error.code).toBe('base-unreachable');
  });

  it('an opener that throws is treated as unreachable', async () => {
    const fs = new NodeFileSystem(join(CHAIN, 'cloud'));
    const open = async () => {
      throw new Error('EACCES: permission denied');
    };
    const err = await loadResolvedProject(fs, open, new Map()).catch((e) => e);
    expect(err).toBeInstanceOf(ProjectLoadError);
    expect(err.reason).toBe('base-unreachable');
    expect(err.message).toContain('EACCES');
  });
});
