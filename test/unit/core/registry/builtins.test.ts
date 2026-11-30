import { describe, it, expect } from 'vitest';
import { NodeDef, nodeDefLayer } from '@/types/nodeDefSchema';
import { resolveIcon } from '@/components/nodes/iconMap';
import { builtinNodeDefs } from '@/core/registry/builtins';
import { loadBuiltins } from '@/core/registry/loader';

describe('built-in NodeDefs', () => {
  it('has exactly 38 built-in NodeDef objects (C3.2)', () => {
    expect(builtinNodeDefs).toHaveLength(38);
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

  it('loadBuiltins returns all 38 NodeDefs', () => {
    const map = loadBuiltins();
    expect(map.size).toBe(38);
  });

  it('every logical built-in has at least one port', () => {
    for (const def of builtinNodeDefs) {
      if (nodeDefLayer(def) === 'deployment') continue;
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

  it('waf and auth-provider are tagged trust-enforcer at 1.1.0', () => {
    for (const name of ['waf', 'auth-provider']) {
      const def = builtinNodeDefs.find(
        (d) => d.metadata.namespace === 'security' && d.metadata.name === name,
      );
      expect(def, name).toBeDefined();
      expect(def!.metadata.tags).toContain('trust-enforcer');
      expect(def!.metadata.version).toBe('1.1.0');
    }
  });

  it('container no longer mentions a deployment boundary, at 1.0.1', () => {
    const def = builtinNodeDefs.find(
      (d) => d.metadata.namespace === 'compute' && d.metadata.name === 'container',
    );
    expect(def).toBeDefined();
    expect(def!.metadata.description).not.toMatch(/deployment boundary/i);
    expect(def!.metadata.version).toBe('1.0.1');
    expect(def!.metadata.layer).toBeUndefined();
  });

  describe('zone/* deployment-layer types', () => {
    const zoneNames = ['environment', 'region', 'network', 'cluster', 'namespace', 'host'];
    const zones = builtinNodeDefs.filter((d) => d.metadata.namespace === 'zone');

    it('builtins include six zone/* types with layer deployment and no ports', () => {
      expect(zones.map((d) => d.metadata.name).sort()).toEqual([...zoneNames].sort());
      for (const def of zones) {
        expect(def.metadata.layer).toBe('deployment');
        expect(def.metadata.version).toBe('1.0.0');
        expect(def.metadata.shape).toBe('container');
        expect(def.spec.ports ?? []).toHaveLength(0);
        expect(def.spec.ai?.context).toBeTruthy();
      }
    });

    it('every zone icon resolves', () => {
      for (const def of zones) {
        expect(resolveIcon(def.metadata.icon), def.metadata.name).not.toBeNull();
      }
    });
  });
});
