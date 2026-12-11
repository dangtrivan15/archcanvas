import { describe, it, expect } from 'vitest';
import { stringify } from 'yaml';
import { exportOfficialNodeDefs } from '@/core/registry/exportOfficial';
import { builtinNodeDefs, parseNodeDef, createRegistry, loadBuiltins } from '@/core/registry';
import { validateNode } from '@/core/graph/validation';
import type { NodeDef } from '@/types/nodeDefSchema';

const entries = exportOfficialNodeDefs(builtinNodeDefs);
const byKey = (key: string) => entries.find((e) => `${e.namespace}/${e.name}` === key)!;
const argOf = (key: string, name: string) =>
  (byKey(key).blob as unknown as NodeDef).spec.args?.find((a) => a.name === name);

describe('exportOfficialNodeDefs', () => {
  it('exports all 40 built-ins including the eight zone types', () => {
    expect(entries).toHaveLength(40);
    expect(entries.filter((e) => e.namespace === 'zone')).toHaveLength(8);
  });

  it('sorts by namespace, then name', () => {
    const keys = entries.map((e) => [e.namespace, e.name] as const);
    const sorted = [...keys].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    expect(keys).toEqual(sorted);
  });

  it('every blob parses with parseNodeDef and equals the source def', () => {
    for (const def of builtinNodeDefs) {
      const entry = byKey(`${def.metadata.namespace}/${def.metadata.name}`);
      const parsed = parseNodeDef(stringify(entry.blob));
      expect('nodeDef' in parsed, entry.name).toBe(true);
      if ('nodeDef' in parsed) expect(parsed.nodeDef).toEqual(def);
    }
  });

  it('blobs are plain JSON: no undefined or null anywhere', () => {
    const bad: string[] = [];
    const walk = (v: unknown, path: string) => {
      if (v === undefined || v === null) bad.push(path);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
      }
    };
    for (const e of entries) walk(e.blob, `${e.namespace}/${e.name}`);
    expect(bad).toEqual([]);
  });

  it('carries trust-enforcer on waf and auth-provider', () => {
    expect(byKey('security/waf').tags).toContain('trust-enforcer');
    expect(byKey('security/auth-provider').tags).toContain('trust-enforcer');
  });

  it('versions are semver', () => {
    for (const e of entries) expect(e.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('entry fields equal blob.metadata', () => {
    for (const e of entries) {
      const m = (e.blob as { metadata: Record<string, unknown> }).metadata;
      expect({
        namespace: e.namespace,
        name: e.name,
        displayName: e.displayName,
        description: e.description,
        tags: e.tags,
        version: e.version,
      }).toEqual({
        namespace: m.namespace,
        name: m.name,
        displayName: m.displayName,
        description: m.description,
        tags: m.tags ?? [],
        version: m.version,
      });
    }
  });

  it('the four fitted types have their new versions and arguments', () => {
    expect(byKey('compute/function').version).toBe('1.1.0');
    expect(argOf('compute/function', 'runtime')?.options).toEqual(
      expect.arrayContaining(['Browser', 'Shell']),
    );
    expect(byKey('compute/service').version).toBe('1.1.0');
    expect(argOf('compute/service', 'language')?.required).toBe(false);
    expect(byKey('data/object-storage').version).toBe('1.1.0');
    expect(argOf('data/object-storage', 'provider')?.options).toContain('S3-compatible');
    expect(byKey('compute/container').version).toBe('1.1.0');
    expect(argOf('compute/container', 'image')?.required).toBe(false);
  });
});

describe('fitted built-in arguments in validation', () => {
  const { registry } = createRegistry(loadBuiltins(), new Map());

  it('a compute/service without language gets no invalid-arg finding', () => {
    const findings = validateNode({ id: 'web', type: 'compute/service' }, registry);
    expect(findings.filter((f) => f.code === 'INVALID_ARG')).toEqual([]);
  });

  it('a compute/function with runtime Shell is valid', () => {
    const findings = validateNode(
      { id: 'fn', type: 'compute/function', args: { runtime: 'Shell' } },
      registry,
    );
    expect(findings.filter((f) => f.code === 'INVALID_ARG')).toEqual([]);
  });
});
