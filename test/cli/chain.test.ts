import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, cpSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../../src-cli/run';
import { NodeFileSystem } from '@/platform/nodeFileSystem';
import { loadResolvedProject } from '@/storage/extendsResolver';
import { ProjectLoadError } from '@/storage/fileResolver';
import type { FakeGitHub } from '../helpers/fakeGitHub';
import { cliIo, copyFixtureGroup, fixtureGitHub, folderGitHub, pinYaml } from '../helpers/fixturePins';

const CHAIN = resolve(__dirname, '../fixtures/format-v1/extends-chain');
/** A temp copy of the extends-chain group: the CLI writes downloaded copies into the project it opens. */
let tmp: string;

beforeEach(() => {
  tmp = copyFixtureGroup('extends-chain');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function json(cmd: string, argv: string[], cwd = tmp, github: FakeGitHub = fixtureGitHub()) {
  const io = cliIo(cwd, github);
  const code = await run([cmd, '--json', ...argv], io);
  return { code, doc: JSON.parse(io.out.join('')) };
}

/** The temp group as the repository fixtures/extends-chain; read when called, so call it after editing. */
const editedChain = () => folderGitHub({ 'extends-chain': tmp });

const entry = (doc: any, key: string) => doc.result.types.find((t: any) => t.key === key);

describe('extending projects: inherited type definitions', () => {
  it('catalog on cloud lists the base custom type with source base', async () => {
    const { code, doc } = await json('catalog', ['--root', join(tmp, 'cloud')]);
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger')).toMatchObject({ source: 'base', version: '1.0.0', displayName: 'Core Ledger' });
    expect(entry(doc, 'compute/service').source).toBe('builtin');
  });

  it('validate on cloud sees the inherited type: no unknown-node-type finding', async () => {
    const { doc } = await json('validate', ['--root', join(tmp, 'cloud')]);
    expect(doc.result.findings.map((f: any) => f.id)).not.toContain('unknown-node-type');
  });

  it('catalog reaches the type through two bases (onprem -> cloud -> core)', async () => {
    const { doc } = await json('catalog', ['--root', join(tmp, 'onprem')]);
    expect(entry(doc, 'acme/ledger').source).toBe('base');
  });

  it('an override in the extending project wins and reports source project', async () => {
    const { code, doc } = await json('catalog', ['--root', join(tmp, 'cloud-override')]);
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger')).toMatchObject({ source: 'project', version: '3.0.0' });
  });

  it("a base's type-definition problems are one info finding that names the base", async () => {
    writeProjectFile(join(tmp, 'core', 'archcanvas', 'nodedefs', 'bad.yaml'), 'not: a nodedef\n');
    writeProjectFile(join(tmp, 'core', 'archcanvas', 'nodedefs', 'worse.yaml'), ':::{{ not yaml');
    const { code, doc } = await json('validate', ['--root', join(tmp, 'cloud')], tmp, editedChain());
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
    writeProjectFile(join(tmp, 'core', 'archcanvas', 'nodedefs', 'ledger.yaml'), ':::{{ not yaml');
    const { code, doc } = await json('catalog', ['--root', join(tmp, 'cloud')], tmp, editedChain());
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
    const r = await json(cmd, ['--root', join(tmp, fixture)]);
    expect(r.code).toBe(2);
    expect(r.doc.error.code).toBe(code);
    expect(r.doc.command).toBe(cmd);
    expect(r.doc.result).toBeUndefined();
  });

  it('commands that need no project do not resolve one', async () => {
    const r = await json('guide', [], join(tmp, 'dangling'));
    expect(r.code).toBe(0);
    const v = await json('version', [], join(tmp, 'dangling'));
    expect(v.code).toBe(0);
  });
});

describe('opener', () => {
  it('resolves a project root and a pinned path with spaces and unicode', async () => {
    const dir = join(tmp, 'proj ä b');
    cpSync(join(tmp, 'core'), join(dir, 'core'), { recursive: true });
    cpSync(join(tmp, 'cloud'), join(dir, 'cloud'), { recursive: true });
    const main = join(dir, 'cloud', 'archcanvas', 'main.yaml');
    const text = readFileSync(main, 'utf8');
    writeProjectFile(main, text.replace(', path: core }', ', path: proj ä b/core }'));
    expect(readFileSync(main, 'utf8')).not.toBe(text);
    const { code, doc } = await json('catalog', ['--root', join(dir, 'cloud')], tmp, editedChain());
    expect(code).toBe(0);
    expect(entry(doc, 'acme/ledger').source).toBe('base');
  });

  it('a pinned folder without archcanvas/main.yaml is unreachable', async () => {
    mkdirSync(join(tmp, 'empty'));
    writeProjectFile(join(tmp, 'empty', 'README.md'), 'Not a project.\n');
    mkdirSync(join(tmp, 'ext', 'archcanvas'), { recursive: true });
    writeProjectFile(
      join(tmp, 'ext', 'archcanvas', 'main.yaml'),
      `apiVersion: v1\nextends: b\nprojects:\n  b: ${pinYaml('extends-chain', 'empty')}\n`,
    );
    const r = await json('validate', ['--root', join(tmp, 'ext')], tmp, editedChain());
    expect(r.code).toBe(2);
    expect(r.doc.error.code).toBe('base-unreachable');
    expect(r.doc.error.message).toContain('no ArchCanvas project at empty');
  });

  it('an opener that throws is treated as unreachable', async () => {
    const fs = new NodeFileSystem(join(CHAIN, 'cloud'));
    const open = async () => {
      throw new Error('EACCES: permission denied');
    };
    const err = await loadResolvedProject(fs, open).catch((e) => e);
    expect(err).toBeInstanceOf(ProjectLoadError);
    expect(err.reason).toBe('base-unreachable');
    expect(err.message).toContain('EACCES');
  });
});

describe('a patch that removes a base zone', () => {
  const zoned = (own: string) => {
    const main = readFileSync(join(tmp, 'core', 'archcanvas', 'main.yaml'), 'utf8').replace(
      'nodes:\n',
      'default: gone\nnodes:\n  - id: gone\n    type: zone/network\n    trust: low\n  - id: keeper\n    type: zone/network\n    trust: high\n    acceptsFrom: [gone]\n',
    );
    writeProjectFile(join(tmp, 'core', 'archcanvas', 'main.yaml'), main);
    const cloud = readFileSync(join(tmp, 'cloud', 'archcanvas', 'main.yaml'), 'utf8').replace('nodes:\n', `nodes:\n${own}`);
    writeProjectFile(join(tmp, 'cloud', 'archcanvas', 'main.yaml'), cloud);
  };

  it('validate gives no zone-unknown for an acceptsFrom or a default that named it', async () => {
    zoned('  - id: gone\n    remove: true\n');
    const { doc } = await json('validate', ['--root', join(tmp, 'cloud')], tmp, editedChain());
    expect(doc.result.findings.map((f: any) => f.id)).not.toContain('zone-unknown');
  });

  it('control: without the removal the same project resolves cleanly too (the zone exists)', async () => {
    zoned('');
    const { doc } = await json('validate', ['--root', join(tmp, 'cloud')], tmp, editedChain());
    expect(doc.result.findings.map((f: any) => f.id)).not.toContain('zone-unknown');
  });
});

describe('a zone whose acceptsFrom emptied in a patch stays closed', () => {
  const setup = (acceptsLine: string) => {
    const core = join(tmp, 'core', 'archcanvas', 'main.yaml');
    writeProjectFile(
      core,
      readFileSync(core, 'utf8').replace(
        'nodes:\n',
        'nodes:\n  - id: zin\n    type: zone/network\n    trust: low\n    contains: [api]\n  - id: zout\n    type: zone/network\n    trust: high\n    contains: [db]\n',
      ),
    );
    const cloud = join(tmp, 'cloud', 'archcanvas', 'main.yaml');
    writeProjectFile(cloud, readFileSync(cloud, 'utf8').replace('nodes:\n', `nodes:\n  - id: zout\n${acceptsLine}`));
  };
  const ids = async () => {
    const { doc } = await json('validate', ['--root', join(tmp, 'cloud')], tmp, editedChain());
    return doc.result.findings.map((f: any) => f.id);
  };

  it('acceptsFrom: [] (what the app writes) still reports the crossing', async () => {
    setup('    acceptsFrom: []\n');
    expect(await ids()).toContain('access-rule-violated');
  });

  it('control: with the key gone the zone admits everything, so the finding disappears', async () => {
    setup('    description: x\n');
    expect(await ids()).not.toContain('access-rule-violated');
  });
});
