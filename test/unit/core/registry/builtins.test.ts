import { describe, it, expect } from 'vitest';
import { NodeDef } from '@/types/nodeDefSchema';
import { resolveIcon } from '@/components/nodes/iconMap';
import { builtinNodeDefs } from '@/core/registry/builtins';
import { loadBuiltins } from '@/core/registry/loader';

describe('built-in NodeDefs', () => {
  it('has exactly 40 built-in NodeDef objects (C3.2)', () => {
    expect(builtinNodeDefs).toHaveLength(40);
  });

  it('every built-in passes nodeDefSchema.parse() without error (C3.3)', () => {
    for (const def of builtinNodeDefs) {
      const result = NodeDef.safeParse(def);
      if (!result.success) {
        throw new Error(
          `Failed to validate ${def.metadata.namespace}/${def.metadata.name}: ${result.error.message}`,
        );
      }
      expect(result.data.kind).toBe('NodeDef');
      expect(result.data.apiVersion).toBe('v1');
    }
  });

  it('loadBuiltins returns all 40 NodeDefs', () => {
    const map = loadBuiltins();
    expect(map.size).toBe(40);
  });

  it('every non-zone built-in has at least one port', () => {
    for (const def of builtinNodeDefs) {
      if (def.metadata.namespace === 'zone') continue;
      const key = `${def.metadata.namespace}/${def.metadata.name}`;
      expect(def.spec.ports?.length, `${key} has no ports`).toBeGreaterThan(0);
    }
  });

  it('every built-in has an ai.context string', () => {
    for (const def of builtinNodeDefs) {
      const key = `${def.metadata.namespace}/${def.metadata.name}`;
      expect(def.spec.ai?.context, `${key} has no ai.context`).toBeTruthy();
    }
  });

  it('no duplicate namespace/name combinations', () => {
    const keys = new Set<string>();
    for (const def of builtinNodeDefs) {
      const key = `${def.metadata.namespace}/${def.metadata.name}`;
      expect(keys.has(key), `Duplicate key: ${key}`).toBe(false);
      keys.add(key);
    }
  });

  it('covers all 10 expected namespaces (C3.4)', () => {
    const namespaces = new Set(
      builtinNodeDefs.map((d) => d.metadata.namespace),
    );
    expect(namespaces).toEqual(
      new Set([
        'compute',
        'data',
        'messaging',
        'network',
        'client',
        'integration',
        'security',
        'observability',
        'ai',
        'zone',
      ]),
    );
  });

  it('builtinNodeDefs is a static array (C3.1, C3.5)', () => {
    // Verify it's a plain array of objects, not the result of YAML parsing
    expect(Array.isArray(builtinNodeDefs)).toBe(true);
    for (const def of builtinNodeDefs) {
      expect(typeof def).toBe('object');
      expect(def).not.toBeNull();
      expect(def.kind).toBe('NodeDef');
    }
  });

  it('waf and auth-provider are tagged trust-enforcer', () => {
    const versions: Record<string, string> = { waf: '1.1.0', 'auth-provider': '1.2.0' };
    for (const name of ['waf', 'auth-provider']) {
      const def = builtinNodeDefs.find(
        (d) => d.metadata.namespace === 'security' && d.metadata.name === name,
      );
      expect(def, name).toBeDefined();
      expect(def!.metadata.tags).toContain('trust-enforcer');
      expect(def!.metadata.version).toBe(versions[name]);
    }
  });

  it('container no longer mentions a deployment boundary, and is at 1.1.0', () => {
    const def = builtinNodeDefs.find(
      (d) => d.metadata.namespace === 'compute' && d.metadata.name === 'container',
    );
    expect(def).toBeDefined();
    expect(def!.metadata.description).not.toMatch(/deployment boundary/i);
    expect(def!.metadata.version).toBe('1.1.0');
  });

  describe('zone/* types', () => {
    const zoneNames = ['environment', 'region', 'network', 'cluster', 'namespace', 'host', 'cloud-account', 'vendor'];
    const zones = builtinNodeDefs.filter((d) => d.metadata.namespace === 'zone');

    it('builtins include eight zone/* types with no ports', () => {
      expect(zones.map((d) => d.metadata.name).sort()).toEqual([...zoneNames].sort());
      for (const def of zones) {
        expect(def.metadata).not.toHaveProperty('layer');
        expect(def.metadata.version).toBe(def.metadata.name === 'environment' ? '1.1.0' : '1.0.0');
        expect(def.metadata.shape).toBe('container');
        expect(def.spec.ports ?? []).toHaveLength(0);
        expect(def.spec.ai?.context).toBeTruthy();
      }
    });

    it('the cloud mark is only on cloud-account and vendor', () => {
      const icon = (n: string) => zones.find((d) => d.metadata.name === n)!.metadata.icon;
      expect(icon('cloud-account')).toBe('Cloud');
      expect(icon('vendor')).toBe('CloudCog');
      expect(icon('environment')).toBe('Building2');
      for (const d of zones.filter((z) => !['cloud-account', 'vendor'].includes(z.metadata.name)))
        expect(d.metadata.icon).not.toMatch(/^Cloud/);
      // Nor on any node type: the canvas Key defines the mark as a zone's.
      for (const d of builtinNodeDefs.filter((b) => b.metadata.namespace !== 'zone'))
        expect(d.metadata.icon, `${d.metadata.namespace}/${d.metadata.name}`).not.toMatch(/^Cloud/);
    });

    it('every zone icon resolves', () => {
      for (const def of zones) {
        expect(resolveIcon(def.metadata.icon), def.metadata.name).not.toBeNull();
      }
    });
  });

  it('every built-in icon resolves (an icon missing from iconMap draws a fallback glyph)', () => {
    for (const def of builtinNodeDefs) {
      expect(resolveIcon(def.metadata.icon), `${def.metadata.namespace}/${def.metadata.name}`).not.toBeNull();
    }
  });
});

it('keeps database and vector jobs technology-neutral and stacks opt-in', () => {
  const types = loadBuiltins();
  const db = types.get('data/database')!;
  const vectors = types.get('ai/vector-store')!;
  expect([db.metadata.version, vectors.metadata.version]).toEqual(['2.0.0', '2.0.0']);
  expect(db.spec.args ?? []).toEqual([]);
  expect(db.variants).toBeUndefined();
  expect(db.spec.ports?.map(p => p.name)).toEqual(['query-in']);
  expect(vectors.spec.args?.map(a => a.name)).toEqual(['dimensions', 'metric']);
  for (const port of vectors.spec.ports!) expect(port.protocol).toEqual(['HTTP', 'gRPC', 'SQL']);
  expect(builtinNodeDefs.some(def => def.metadata.namespace === 'postgres')).toBe(false);
});
