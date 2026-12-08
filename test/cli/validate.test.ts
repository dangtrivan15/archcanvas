import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';

const FIX = resolve(__dirname, '../fixtures/format-v1');
let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-validate-')));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function cli(argv: string[], cwd = tmp) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

async function validateJson(argv: string[], cwd?: string) {
  const r = await cli(['validate', '--json', ...argv], cwd);
  return { code: r.code, doc: JSON.parse(r.out) };
}

const ids = (doc: any) => doc.result.findings.map((f: any) => f.id as string);

describe('validate', () => {
  it('reports stray files, naming the leftover overlay', async () => {
    const { doc } = await validateJson(['--root', join(FIX, 'unreferenced')]);
    const found = doc.result.findings.filter((f: any) => f.id === 'file-unreferenced');
    expect(found.map((f: any) => f.file).sort()).toEqual(['.archcanvas/deployments/old.yaml', '.archcanvas/stray.yaml']);
    expect(found.find((f: any) => f.file.endsWith('old.yaml')).message).toContain('overlay');
    expect(found.every((f: any) => f.severity === 'warning')).toBe(true);
  });

  it('extends/remote-worker: exit 0, no error findings', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'extends/remote-worker')]);
    expect(code).toBe(0);
    expect(doc.result.summary.error).toBe(0);
  });

  it('extends-chain/onprem: --fail-on warning exits 1, --fail-on critical exits 0', async () => {
    const warn = await validateJson(['--root', join(FIX, 'extends-chain/onprem'), '--fail-on', 'warning']);
    expect(warn.code).toBe(1);
    const crit = await validateJson(['--root', join(FIX, 'extends-chain/onprem'), '--fail-on', 'critical']);
    expect(crit.code).toBe(0);
    expect(crit.doc.result.summary.critical).toBe(0);
  });

  it('extends-chain/cloud: a critical finding fails --fail-on critical but not the default', async () => {
    const crit = await validateJson(['--root', join(FIX, 'extends-chain/cloud'), '--fail-on', 'critical']);
    expect(crit.code).toBe(1);
    expect(crit.doc.result.summary.critical).toBeGreaterThan(0);
    const dflt = await validateJson(['--root', join(FIX, 'extends-chain/cloud')]);
    expect(dflt.code).toBe(0);
  });

  it('downstream: exit 1 with link-project-undeclared and link-target-missing', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'linked/downstream')]);
    expect(code).toBe(1);
    expect(ids(doc)).toContain('link-project-undeclared');
    expect(ids(doc)).toContain('link-target-missing');
  });

  it('downstream --require-projects: gone-node is error', async () => {
    const { doc } = await validateJson(['--root', join(FIX, 'linked/downstream'), '--require-projects']);
    const f = doc.result.findings.find((x: any) => x.id === 'link-project-unreachable');
    expect(f.severity).toBe('error');
  });

  it('--project upstream=<abs path> is used', async () => {
    const up = join(tmp, 'up');
    cpSync(join(FIX, 'linked/upstream'), up, { recursive: true });
    writeFileSync(join(up, '.archcanvas', 'main.yaml'), 'apiVersion: v1\nproject:\n  name: Up\nnodes:\n  - id: other\n    type: compute/service\n');
    const { doc } = await validateJson(['--root', join(FIX, 'linked/downstream'), '--project', `upstream=${up}`]);
    const hit = doc.result.findings.filter((f: any) => f.id === 'link-target-missing' && /up-worker/.test(JSON.stringify(f)));
    expect(hit.length).toBe(1);
  });

  it('broken fixture: file-unparseable x2, version-unsupported, ref-load-failed; exit 1', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'broken')]);
    expect(code).toBe(1);
    const got = ids(doc);
    expect(got.filter((i: string) => i === 'file-unparseable')).toHaveLength(2);
    expect(got).toContain('version-unsupported');
    expect(got).toContain('ref-load-failed');
    expect(doc.result.findings.find((f: any) => f.id === 'ref-load-failed').file).toBe('.archcanvas/main.yaml');
  });

  it('broken fixture messages are single-line and carry no absolute paths', async () => {
    const root = join(FIX, 'broken');
    const { doc } = await validateJson(['--root', root]);
    expect(doc.result.findings.length).toBeGreaterThan(0);
    for (const f of doc.result.findings) {
      expect(f.message).not.toContain('\n');
      expect(f.message).not.toContain(root);
      expect(f.message).not.toContain(tmpdir());
    }
    const missing = doc.result.findings.find((f: any) => f.id === 'ref-load-failed');
    expect(missing.message).toBe("Failed to load ref 'missing.yaml': not found");
  });

  it('main.yaml apiVersion v9: exit 2, project-unloadable, envelope under --json', async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(join(tmp, '.archcanvas', 'main.yaml'), 'apiVersion: v9\nnodes: []\n');
    const { code, doc } = await validateJson(['--root', tmp]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('project-unloadable');
    expect(doc.apiVersion).toBe('v1');
    expect(doc.command).toBe('validate');
  });

  it('an extending project resolves its base: exit 0 for extends/cluster', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'extends/cluster')]);
    expect(code).toBe(0);
    expect(doc.result.summary.error).toBe(0);
  });

  it('zones are not orphans: no orphan-node in the extends fixtures', async () => {
    for (const fx of ['local', 'cluster', 'remote-worker']) {
      const { doc } = await validateJson(['--root', join(FIX, 'extends', fx)]);
      expect(ids(doc)).not.toContain('orphan-node');
    }
  });

  it('a base that cannot be opened: exit 2, base-unreachable, envelope under --json', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'extends-chain/dangling')]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('base-unreachable');
    expect(doc.command).toBe('validate');
  });

  it('an extends loop: exit 2, extends-cycle', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'extends-chain/cycle-a')]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('extends-cycle');
  });

  it('a base whose main.yaml cannot load: exit 2, base-unloadable', async () => {
    mkdirSync(join(tmp, 'base', '.archcanvas'), { recursive: true });
    writeFileSync(join(tmp, 'base', '.archcanvas', 'main.yaml'), 'apiVersion: v9\nnodes: []\n');
    mkdirSync(join(tmp, 'ext', '.archcanvas'), { recursive: true });
    writeFileSync(
      join(tmp, 'ext', '.archcanvas', 'main.yaml'),
      'apiVersion: v1\nextends: base\nprojects:\n  base: { path: ../base }\n',
    );
    const { code, doc } = await validateJson(['--root', join(tmp, 'ext')]);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('base-unloadable');
  });

  it('--fail-on bogus: exit 2 usage', async () => {
    const { code, doc } = await validateJson(['--root', join(FIX, 'extends/cluster'), '--fail-on', 'bogus']);
    expect(code).toBe(2);
    expect(doc.error.code).toBe('usage');
  });

  it('a v0 project with inline positions and no deployments: exit 0, no version or deployment ids', async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(
      join(tmp, '.archcanvas', 'main.yaml'),
      'project:\n  name: V0\nnodes:\n  - id: svc\n    type: compute/service\n    position: { x: 10, y: 20 }\n',
    );
    const { code, doc } = await validateJson(['--root', tmp]);
    expect(code).toBe(0);
    expect(ids(doc).filter((i: string) => /version|deployment/.test(i))).toEqual([]);
  });

  it('CLI findings have no null-valued keys and only contract keys', async () => {
    for (const fx of ['extends/remote-worker', 'linked/downstream', 'broken']) {
      const { doc } = await validateJson(['--root', join(FIX, fx)]);
      for (const f of doc.result.findings) {
        for (const [k, v] of Object.entries(f)) {
          expect(v).not.toBeNull();
          expect(['id', 'severity', 'message', 'file', 'address', 'suggestion', 'project']).toContain(k);
        }
      }
    }
  });

  it('text mode ends with a summary line', async () => {
    const r = await cli(['validate', '--root', join(FIX, 'broken')]);
    expect(r.code).toBe(1);
    expect(r.out.trimEnd().split('\n').pop()).toMatch(/^Summary: \d+ error, \d+ critical, \d+ warning, \d+ info$/);
  });

  describe('--min-severity', () => {
    const root = () => join(FIX, 'extends-chain/onprem');

    it('warning: no info findings; summary and exit code unchanged', async () => {
      const all = await validateJson(['--root', root()]);
      const floor = await validateJson(['--root', root(), '--min-severity', 'warning']);
      expect(all.doc.result.summary.info).toBeGreaterThan(0);
      expect(floor.doc.result.findings.filter((f: any) => f.severity === 'info')).toEqual([]);
      expect(floor.doc.result.findings).toEqual(all.doc.result.findings.filter((f: any) => f.severity !== 'info'));
      expect(floor.doc.result.summary).toEqual(all.doc.result.summary);
      expect(floor.code).toBe(all.code);
    });

    it('the exit code still counts findings below the floor', async () => {
      const { code, doc } = await validateJson(['--root', root(), '--min-severity', 'error', '--fail-on', 'warning']);
      expect(doc.result.findings).toEqual([]);
      expect(doc.result.summary.warning).toBeGreaterThan(0);
      expect(code).toBe(1);
    });

    it('the default is info: output identical to an explicit --min-severity info, nothing hidden', async () => {
      for (const json of [true, false]) {
        const extra = json ? ['--json'] : [];
        const def = await cli(['validate', '--root', root(), ...extra]);
        const info = await cli(['validate', '--root', root(), '--min-severity', 'info', ...extra]);
        expect(info.out).toBe(def.out);
      }
      const { doc } = await validateJson(['--root', root()]);
      const s = doc.result.summary;
      expect(doc.result.findings).toHaveLength(s.error + s.critical + s.warning + s.info);
    });

    it('text output filters the list and keeps the full summary line', async () => {
      const def = await cli(['validate', '--root', root()]);
      const r = await cli(['validate', '--root', root(), '--min-severity', 'critical']);
      expect(r.out).not.toMatch(/^(warning|info) \(\d+\)$/m);
      expect(r.out.trimEnd().split('\n').pop()).toBe(def.out.trimEnd().split('\n').pop());
    });

    it('rejects an unknown severity', async () => {
      const { code, doc } = await validateJson(['--root', root(), '--min-severity', 'loud']);
      expect(code).toBe(2);
      expect(doc.error.code).toBe('usage');
    });
  });

  it('a ref that leaves .archcanvas/ is a ref-invalid error and exits 1', async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(
      join(tmp, '.archcanvas', 'main.yaml'),
      'apiVersion: v1\nproject:\n  name: P\nnodes:\n  - id: sub\n    ref: ../x.yaml\n',
    );
    const { code, doc } = await validateJson(['--root', tmp]);
    expect(code).toBe(1);
    expect(ids(doc)).toContain('ref-invalid');
  });

  it('a backslash in a codeRef or a decision path is a missing-file warning, not a crash', async () => {
    mkdirSync(join(tmp, '.archcanvas'));
    writeFileSync(
      join(tmp, '.archcanvas', 'main.yaml'),
      [
        'apiVersion: v1',
        'project:',
        '  name: P',
        'nodes:',
        '  - id: a',
        '    type: compute/service',
        "    codeRefs: ['src\\api.ts']",
        '  - id: b',
        '    type: compute/service',
        'edges:',
        '  - from: { node: a }',
        '    to: { node: b }',
        '    enforcedBy:',
        "      - kind: network-policy",
        "        decision: 'docs\\adr-1.md'",
        '',
      ].join('\n'),
    );
    const { code, doc } = await validateJson(['--root', tmp]);
    expect(code).toBe(0);
    expect(ids(doc)).toContain('coderef-missing');
    expect(ids(doc)).toContain('decision-missing');
  });
});
