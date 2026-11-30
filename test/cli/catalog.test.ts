import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';
import { loadBuiltins } from '@/core/registry/loader';

let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-catalog-')));
  mkdirSync(join(tmp, '.archcanvas'));
  writeFileSync(join(tmp, '.archcanvas', 'main.yaml'), 'project:\n  name: T\nnodes: []\n');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { stdout: (s) => out.push(s), stderr: (s) => err.push(s), cwd: tmp };
  const code = await run(argv, io);
  return { code, out: out.join(''), err: err.join('') };
}

async function catalogJson(extra: string[] = []) {
  const r = await cli(['catalog', '--json', ...extra]);
  return { code: r.code, doc: JSON.parse(r.out) };
}

describe('catalog', () => {
  it('bare project: every type is builtin, sorted by key', async () => {
    const { code, doc } = await catalogJson();
    expect(code).toBe(0);
    const types = doc.result.types as { key: string; source: string; tags: string[] }[];
    expect(types.length).toBeGreaterThan(0);
    expect(types.every((t) => t.source === 'builtin')).toBe(true);
    const keys = types.map((t) => t.key);
    expect(keys).toEqual([...keys].sort());
    expect(keys).toContain('compute/service');
    expect(types.every((t) => Array.isArray(t.tags))).toBe(true);
  });

  it('a project-local override reports source project', async () => {
    mkdirSync(join(tmp, '.archcanvas', 'nodedefs'));
    writeFileSync(
      join(tmp, '.archcanvas', 'nodedefs', 'service.yaml'),
      [
        'kind: NodeDef',
        'apiVersion: v1',
        'metadata:',
        '  name: service',
        '  namespace: compute',
        '  version: 9.0.0',
        '  displayName: Local Service',
        '  description: Overridden',
        '  icon: Server',
        '  shape: rectangle',
        'spec: {}',
        '',
      ].join('\n'),
    );
    const { doc } = await catalogJson();
    const svc = doc.result.types.find((t: any) => t.key === 'compute/service');
    expect(svc.source).toBe('project');
    expect(svc.version).toBe('9.0.0');
    const other = doc.result.types.find((t: any) => t.key === 'data/database');
    expect(other.source).toBe('builtin');
  });

  it('--layer deployment returns exactly the six zone types', async () => {
    const { doc } = await catalogJson(['--layer', 'deployment']);
    expect(doc.result.types.map((t: any) => t.key)).toEqual([
      'zone/cluster',
      'zone/environment',
      'zone/host',
      'zone/namespace',
      'zone/network',
      'zone/region',
    ]);
    expect(doc.result.types.every((t: any) => t.layer === 'deployment')).toBe(true);
  });

  it('--layer logical excludes zone types', async () => {
    const { doc } = await catalogJson(['--layer', 'logical']);
    expect(doc.result.types.some((t: any) => t.key.startsWith('zone/'))).toBe(false);
  });

  it('maps args and ports from the definition', async () => {
    const { doc } = await catalogJson();
    const entry = doc.result.types.find((t: any) => t.key === 'compute/service');
    const def = loadBuiltins().get('compute/service')!;
    expect(entry.displayName).toBe(def.metadata.displayName);
    expect(entry.ports).toEqual(
      (def.spec.ports ?? []).map((p) => ({
        name: p.name,
        direction: p.direction,
        protocols: p.protocol,
        ...(p.description !== undefined ? { description: p.description } : {}),
      })),
    );
    expect(entry.args.map((a: any) => a.name)).toEqual((def.spec.args ?? []).map((a) => a.name));
    for (const a of entry.args) expect(typeof a.required).toBe('boolean');
  });

  it('--layer bogus: exit 2', async () => {
    const r = await cli(['catalog', '--layer', 'bogus']);
    expect(r.code).toBe(2);
  });

  it('text output groups by namespace, one line per type', async () => {
    const r = await cli(['catalog']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/compute\/service\s+\S+\s+Service\s+\[builtin\]/);
    expect(r.out).toMatch(/^compute$/m);
  });
});
