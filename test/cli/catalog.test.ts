import { writeProjectFile } from '../helpers/marked';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, type CliIo } from '../../src-cli/run';
import { loadBuiltins } from '@/core/registry/loader';
import { stringify } from 'yaml';
import { STACK_TYPE } from '../helpers/stackTypes';

let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-catalog-')));
  mkdirSync(join(tmp, 'archcanvas'));
  writeProjectFile(join(tmp, 'archcanvas', 'main.yaml'), 'project:\n  name: T\nnodes: []\n');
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
    mkdirSync(join(tmp, 'archcanvas', 'nodedefs'));
    writeProjectFile(
      join(tmp, 'archcanvas', 'nodedefs', 'service.yaml'),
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

  it('an older downloaded official copy loses to a newer built-in and reports builtin', async () => {
    const builtin = loadBuiltins().get('security/auth-provider')!;
    mkdirSync(join(tmp, 'archcanvas', 'nodedefs'), { recursive: true });
    writeProjectFile(
      join(tmp, 'archcanvas', 'nodedefs', 'auth-provider.yaml'),
      [
        'kind: NodeDef',
        'apiVersion: v1',
        'metadata:',
        '  name: auth-provider',
        '  namespace: security',
        '  version: 1.0.0',
        '  displayName: Old Auth',
        '  description: Stale copy',
        '  icon: Shield',
        '  shape: octagon',
        'spec: {}',
        '',
      ].join('\n'),
    );
    writeProjectFile(
      join(tmp, 'archcanvas', 'registry.lock.yaml'),
      'lockfileVersion: 1\nresolvedAt: "2026-01-01T00:00:00.000Z"\nentries:\n  security/auth-provider:\n    version: 1.0.0\n    source: remote-official\n',
    );
    const { doc } = await catalogJson();
    const entry = doc.result.types.find((t: any) => t.key === 'security/auth-provider');
    expect(entry.source).toBe('builtin');
    expect(entry.version).toBe(builtin.metadata.version);
  });

  it('entries carry no layer field and zone types are listed', async () => {
    const { doc } = await catalogJson();
    expect(doc.result.types.some((t: any) => 'layer' in t)).toBe(false);
    expect(doc.result.types.filter((t: any) => t.key.startsWith('zone/'))).toHaveLength(8);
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

  it('--layer is an unknown flag: exit 2', async () => {
    const r = await cli(['catalog', '--layer', 'deployment']);
    expect(r.code).toBe(2);
  });

  it('text output groups by namespace, one line per type', async () => {
    const r = await cli(['catalog']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/compute\/service\s+\S+\s+Service\s+\[builtin\]/);
    expect(r.out).toMatch(/^compute$/m);
  });
  describe('stack types', () => {
    function installStack() {
      mkdirSync(join(tmp, 'archcanvas', 'nodedefs'), { recursive: true });
      writeProjectFile(join(tmp, 'archcanvas', 'nodedefs', 'server.yaml'), stringify(STACK_TYPE));
    }

    it('lists what a stack implements and which stacks do each job', async () => {
      installStack();
      const { doc } = await catalogJson();
      const stack = doc.result.types.find((t: any) => t.key === 'test-stack/server');
      expect(stack.implements).toEqual(['data/database', 'ai/vector-store', 'security/auth-provider']);
      expect(stack.implementedBy).toBeUndefined();
      const db = doc.result.types.find((t: any) => t.key === 'data/database');
      expect(db.implementedBy).toEqual(['test-stack/server']);
      expect(db.implements).toBeUndefined();
    });

    it('text output ends a stack line with its implements list', async () => {
      installStack();
      const r = await cli(['catalog']);
      expect(r.out).toMatch(/test-stack\/server .*implements: data\/database, ai\/vector-store, security\/auth-provider$/m);
    });

    it('bare project: no entry has implements or implementedBy', async () => {
      const { doc } = await catalogJson();
      expect(doc.result.types.some((t: any) => 'implements' in t || 'implementedBy' in t)).toBe(false);
    });
  });
});
