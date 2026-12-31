import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { edgeKeyOf } from '@/types/edgeKey';
import { PATH_FIELDS } from '@/storage/patch';
import { run, COMMANDS, type CliIo } from '../../src-cli/run';
import { GUIDE_MARKDOWN } from '../../src-cli/guide';
import { writeProjectFile } from '../helpers/marked';
import { STACK_TYPE } from '../helpers/stackTypes';

const GUIDE_SOURCE = readFileSync(resolve(__dirname, '../../src-cli/guide.ts'), 'utf-8');

async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: process.cwd() };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

describe('guide', () => {
  it('prints Markdown mentioning every command and apiVersion', async () => {
    const r = await cli(['guide']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(GUIDE_MARKDOWN + '\n');
    expect(r.out).toContain('apiVersion');
    for (const c of COMMANDS) expect(r.out).toContain(`archcanvas ${c.name}`);
  });

  it('does not need a project', async () => {
    const r = await cli(['guide', '--root', '/nonexistent-dir-xyz']);
    expect(r.code).toBe(0);
  });

  it('--json: result.format is markdown', async () => {
    const r = await cli(['guide', '--json']);
    const doc = JSON.parse(r.out);
    expect(doc.result.format).toBe('markdown');
    expect(doc.result.content).toBe(GUIDE_MARKDOWN);
  });

  it('documents every CLI error code', () => {
    // Literal codes thrown anywhere in the CLI, plus the base codes it passes through from the resolver.
    const thrown = sourcesUnder('src-cli').flatMap((text) => [...text.matchAll(/new CliError\('([a-z-]+)'/g)].map((m) => m[1]));
    const codes = new Set([...thrown, 'internal', 'base-unreachable', 'base-unloadable', 'extends-cycle']);
    expect(codes).toEqual(
      new Set(['usage', 'internal', 'registry', 'community-opt-in', 'project-not-found', 'project-unloadable', 'base-unreachable', 'base-unloadable', 'extends-cycle', 'canvas-unknown', 'address-invalid', 'address-unknown']),
    );
    for (const code of codes) expect(GUIDE_MARKDOWN).toContain(`\`${code}\``);
  });

  it('names only commands and flags that exist', async () => {
    const commands = new Set(COMMANDS.map((c) => c.name));
    for (const m of GUIDE_MARKDOWN.matchAll(/\barchcanvas ([a-z][a-z-]*)/g)) expect(commands).toContain(m[1]);

    const usage = (await cli(['--help'])).out;
    const flags = new Set([
      ...[...usage.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1]),
      ...COMMANDS.flatMap((c) => c.flags.map((f) => f.name)),
    ]);
    for (const m of GUIDE_MARKDOWN.matchAll(/--([a-z][a-z-]*)/g)) expect(flags).toContain(m[1]);
  });

  it('has no deployment-overlay vocabulary left', () => {
    expect(GUIDE_MARKDOWN).not.toMatch(/deployments\/|`deployments`|--deployment|deployment-|\bplace:|crossings\[\]|--layer|`explicit`/);
    expect(GUIDE_MARKDOWN).toContain('### Terms you may know');
  });

  it('does not describe later releases as current', () => {
    expect(GUIDE_MARKDOWN).not.toMatch(/placed automatically/);
    expect(GUIDE_MARKDOWN).toContain('A running ArchCanvas app watches the files and reloads them when they change, and shows a project that extends another as one combined canvas.');
    expect(GUIDE_MARKDOWN).toMatch(/planned/);
  });

  it('covers the in-app AI leftovers and stays generic', () => {
    expect(GUIDE_MARKDOWN).not.toMatch(/auto-saved|add_node|read_project_file/);
    expect(GUIDE_MARKDOWN).toContain('acceptsFrom');
    expect(GUIDE_MARKDOWN).toContain('@<ref-node-id>/<node-id>');
  });

  it('describes projects: entries as git pins', () => {
    expect(GUIDE_MARKDOWN).toContain('link-project-invalid');
    expect(GUIDE_MARKDOWN).toContain('archcanvas update');
    expect(GUIDE_MARKDOWN).toContain('archcanvas/vendor/');
    expect(GUIDE_MARKDOWN).toContain('https://github.com/acme/');
    expect(GUIDE_MARKDOWN).toContain('GH_TOKEN');
    expect(GUIDE_MARKDOWN).not.toContain('CLI is read-only');
    expect(GUIDE_MARKDOWN).not.toContain('is checked out, not on who wrote');
    expect(GUIDE_MARKDOWN).not.toContain('--project');
    expect(GUIDE_MARKDOWN).not.toContain('path: ../');
    expect(GUIDE_MARKDOWN).not.toContain("relative to this project's root");
  });

  it('teaches stack types, jobs and the arrow job rule', () => {
    for (const s of ['implements:', 'jobs:', 'job:', 'edge-job-missing', 'job-type-not-allowed', 'job-name-duplicate', 'unknown-job-type', 'edge-job-unknown', '### Stack types and jobs']) {
      expect(GUIDE_MARKDOWN).toContain(s);
    }
  });

  it('says a changed job replaces the list, and an append only adds one', () => {
    expect(GUIDE_MARKDOWN).toContain('Jobs are not matched by `name`, so to change a job, replace the list; append only to add one');
    expect(GUIDE_MARKDOWN).not.toContain('replace the list or append');
  });

  it('every finding id the guide names is emitted by the source', () => {
    // src-cli emits the CLI error codes; the guide itself is not evidence.
    const all = ['src-web/core', 'src-web/storage', 'src-cli']
      .flatMap(sourcesUnder)
      .filter((text) => text !== GUIDE_SOURCE)
      .join('\n');

    // Backticked kebab-case tokens, minus node types (a/b), flags, and non-finding vocabulary.
    const NOT_FINDINGS = new Set(['trust-enforcer', 'main-yaml']);
    const ids = new Set<string>();
    for (const m of GUIDE_MARKDOWN.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) ids.add(m[1]);
    const FINDING_SUFFIX = /-(missing|unresolved|conflict|duplicate|unknown|unplaced|unassigned|stale|undeclared|violated|unenforced|nested|unsafe-id|invalid|incompatible|unparseable|unloadable|not-found|failed|cycle|unreachable|orphan|mismatch|unsupported|wrong-layer|unsupported-version|unreferenced|outside-root|unused|exists)$/;
    const named = [...ids].filter((id) => !NOT_FINDINGS.has(id) && FINDING_SUFFIX.test(id));
    expect(named.length).toBeGreaterThan(15);
    expect(named).toEqual(
      expect.arrayContaining([
        'project-not-found',
        'patch-target-missing',
        'patch-edge-missing',
        'patch-target-exists',
        'patch-edge-exists',
        'patch-ref-conflict',
        'replace-incompatible',
        'zone-member-unknown',
        'edge-enforcement-unused',
        'base-unreachable',
        'base-unloadable',
        'extends-cycle',
        'canvas-unknown',
        'link-project-invalid',
      ]),
    );
    const missing = named.filter((id) => !new RegExp(`['"\`]${id}['"\`]`).test(all));
    expect(missing).toEqual([]);
  });

  it('teaches the outline vocabulary and the vendor zone', () => {
    const section = (from: string, to: string) =>
      GUIDE_MARKDOWN.slice(GUIDE_MARKDOWN.indexOf(from), GUIDE_MARKDOWN.indexOf(to));
    const s5 = section('## 5.', '## 6.');
    const s6 = section('## 6.', '## 7.');
    expect(s5).toContain('zone/vendor');
    expect(s5).toContain('pipe');
    expect(s5).toContain('carries messages');
    // The outline's name as the format spells it, not only the plain word.
    expect(s5).toContain('A box (`rectangle`) runs code');
    expect(s6).toContain('zone/cloud-account');
    expect(s6).toContain('zone/vendor');
    expect(s6).toContain('availability zone');
  });

  it('the guide describes no catch-all zone', () => {
    // The `migrate` line tells an old project what the command does with a root `default:`.
    const outsideMigrate = GUIDE_MARKDOWN.split('\n').filter((line) => !line.startsWith('- `migrate`:')).join('\n');
    expect(outsideMigrate).not.toMatch(/\bdefault:/);
    expect(outsideMigrate).not.toMatch(/default zone/i);
    expect(outsideMigrate).not.toMatch(/via: default|`default`/);
    expect(GUIDE_MARKDOWN).toContain('in no trust zone');
  });

  it('says how the app draws zones', () => {
    const s6 = GUIDE_MARKDOWN.slice(GUIDE_MARKDOWN.indexOf('## 6.'), GUIDE_MARKDOWN.indexOf('## 7.'));
    for (const s of [
      'The app draws each zone as a frame around the nodes its `contains` lists on the same canvas.',
      'A zone that sets `trust` is drawn with a heavy line',
      'is drawn with a thin line',
      "A zone's own `position` is ignored while it has members on its canvas.",
      "The app places a member that has no position beside its zone's other members.",
      'is shown moved out of the frame',
      'The file keeps its position until someone next moves a node or lays out that canvas in the app.',
      'is shown as a label, not a frame',
    ]) expect(s6).toContain(s);
  });
});

describe('the --json results the guide lists', () => {
  type Obj = Record<string, unknown>;
  let root: string;
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-guide-results-')));
    mkdirSync(join(root, 'archcanvas', 'nodedefs'), { recursive: true });
    writeProjectFile(join(root, 'archcanvas', 'nodedefs', 'server.yaml'), stringify(STACK_TYPE));
    writeProjectFile(
      join(root, 'archcanvas', 'main.yaml'),
      stringify({
        apiVersion: 'v1',
        project: { name: 'P' },
        trustLevels: ['low', 'high'],
        nodes: [
          { id: 'svc', type: 'compute/service' },
          {
            id: 'pg',
            type: 'test-stack/server',
            jobs: [
              { type: 'security/auth-provider', name: 'login' },
              { type: 'data/database', name: 'orders', args: { engine: 'PostgreSQL' } },
            ],
          },
          { id: 'lo', type: 'zone/namespace', trust: 'low', contains: ['svc'] },
          { id: 'hi', type: 'zone/namespace', trust: 'high', contains: ['pg'], enforcedBy: [{ kind: 'mtls' }] },
        ],
        edges: [
          { from: { node: 'svc' }, to: { node: 'pg', job: 'login' } },
          { from: { node: 'svc', port: 'http-out' }, to: { node: 'pg', job: 'orders', port: 'query-in' }, protocol: 'SQL' },
          { from: { node: 'pg', job: 'orders', port: 'replication-out' }, to: { node: 'svc' }, callback: true },
        ],
      }),
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const result = async (command: string) => JSON.parse((await cli([command, '--root', root, '--json'])).out).result;
  /** The guide's entry for `command` in its list of --json results. */
  const line = (command: string) => GUIDE_MARKDOWN.split('\n').find((l) => l.startsWith(`- \`${command}\`: `)) ?? '';
  /** Every key of `objects` is in `shape`, an object written `{ a, b?, … }`. */
  const expectKeys = (shape: string, objects: Obj[]) => {
    const keys = new Set(objects.flatMap((o) => Object.keys(o)));
    expect(keys.size).toBeGreaterThan(0);
    for (const k of keys) expect(shape, k).toMatch(new RegExp(`[{,] ${k}\\??[,} ]`));
  };

  it('catalog: every field of a type, implements and implementedBy included', async () => {
    const { types } = (await result('catalog')) as { types: Obj[] };
    expect(types.some((t) => 'implements' in t) && types.some((t) => 'implementedBy' in t)).toBe(true);
    expectKeys(line('catalog'), types);
  });

  it('crossings: every field of a crossing and of its enforcedBy entries, the jobs included', async () => {
    const { crossings } = (await result('crossings')) as { crossings: (Obj & { enforcedBy: Obj[] })[] };
    for (const k of ['fromJob', 'toJob', 'callback']) expect(crossings.some((c) => k in c), k).toBe(true);
    expectKeys(line('crossings'), crossings);
    const entries = crossings.flatMap((c) => c.enforcedBy);
    expect(entries).toContainEqual({ source: 'node', node: 'main:pg', type: 'security/auth-provider', job: 'login', kind: 'trust-enforcer' });
    for (const k of new Set(entries.flatMap((e) => Object.keys(e)))) expect(line('crossings'), k).toContain(`\`${k}\``);
  });

  it('resolve: every path field, and the key of an edge whose end names a job and a port', () => {
    for (const f of PATH_FIELDS) expect(line('resolve'), f).toContain(`\`${f}\``);
    expect(line('resolve')).toContain(`\`${edgeKeyOf({ node: 'main:api' }, { node: 'main:pg', job: 'orders-db', port: 'query-in' })}\``);
  });
});

/** The text of every .ts/.tsx file under a repo-relative folder. */
function sourcesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name)) out.push(readFileSync(p, 'utf-8'));
    }
  };
  walk(resolve(__dirname, '../..', dir));
  return out;
}
