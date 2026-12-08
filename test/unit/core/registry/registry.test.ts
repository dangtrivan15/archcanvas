import { describe, it, expect } from 'vitest';
import { createRegistry } from '@/core/registry/core';
import type { NodeDef } from '@/types';
import type { LockfileData } from '@/core/registry/lockfile';
import type { TypeRef } from '@/core/registry/version';

function makeNodeDef(
  namespace: string,
  name: string,
  overrides: Partial<{ displayName: string; description: string; tags: string[]; version: string }> = {},
): NodeDef {
  return {
    kind: 'NodeDef',
    apiVersion: 'v1',
    metadata: {
      name,
      namespace,
      version: overrides.version ?? '1.0.0',
      displayName: overrides.displayName ?? name,
      description: overrides.description ?? `A ${name} node`,
      icon: 'Box',
      tags: overrides.tags,
      shape: 'rectangle',
    },
    spec: {
      ports: [{ name: 'in', direction: 'inbound', protocol: ['HTTP'] }],
    },
  };
}

describe('createRegistry', () => {
  const builtinService = makeNodeDef('compute', 'service', {
    displayName: 'Service',
    description: 'A backend service',
    tags: ['backend'],
  });
  const builtinDb = makeNodeDef('data', 'database', {
    displayName: 'Database',
    description: 'A database',
    tags: ['storage'],
  });

  function builtins(): Map<string, NodeDef> {
    return new Map([
      ['compute/service', builtinService],
      ['data/database', builtinDb],
    ]);
  }

  describe('resolve', () => {
    it('resolves built-in by namespace/name', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.resolve('compute/service')).toBe(builtinService);
    });

    it('returns undefined for unknown type', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.resolve('unknown/type')).toBeUndefined();
    });

    it('project-local overrides built-in', () => {
      const localService = makeNodeDef('compute', 'service', {
        displayName: 'Custom Service',
      });
      const projectLocal = new Map([['compute/service', localService]]);
      const { registry } = createRegistry(builtins(), projectLocal);
      expect(registry.resolve('compute/service')).toBe(localService);
    });

    it('resolves project-local only types', () => {
      const custom = makeNodeDef('custom', 'widget');
      const projectLocal = new Map([['custom/widget', custom]]);
      const { registry } = createRegistry(builtins(), projectLocal);
      expect(registry.resolve('custom/widget')).toBe(custom);
    });
  });

  describe('warnings', () => {
    it('no warnings when no overrides', () => {
      const { warnings } = createRegistry(builtins(), new Map());
      expect(warnings).toHaveLength(0);
    });

    it('warns when project-local overrides built-in', () => {
      const localService = makeNodeDef('compute', 'service');
      const projectLocal = new Map([['compute/service', localService]]);
      const { warnings } = createRegistry(builtins(), projectLocal);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('compute/service');
      expect(warnings[0]).toContain('overridden');
    });
  });

  describe('list', () => {
    it('returns all NodeDefs', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.list()).toHaveLength(2);
    });

    it('includes project-local overrides', () => {
      const localService = makeNodeDef('compute', 'service', {
        displayName: 'Custom',
      });
      const projectLocal = new Map([['compute/service', localService]]);
      const { registry } = createRegistry(builtins(), projectLocal);
      const all = registry.list();
      expect(all).toHaveLength(2);
      expect(all.find((d) => d.metadata.name === 'service')?.metadata.displayName).toBe('Custom');
    });
  });

  describe('search', () => {
    it('matches by name', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.search('service')).toHaveLength(1);
    });

    it('matches by displayName', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.search('Database')).toHaveLength(1);
    });

    it('matches by description', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.search('backend')).toHaveLength(1);
    });

    it('matches by tags', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.search('storage')).toHaveLength(1);
    });

    it('is case-insensitive', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.search('SERVICE')).toHaveLength(1);
    });

    it('returns empty for no match', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.search('zzz_nonexistent')).toHaveLength(0);
    });
  });

  describe('listByNamespace', () => {
    it('filters by namespace', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.listByNamespace('compute')).toHaveLength(1);
      expect(registry.listByNamespace('data')).toHaveLength(1);
    });

    it('returns empty for unknown namespace', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.listByNamespace('unknown')).toHaveLength(0);
    });
  });

  describe('resolve with @ version suffix', () => {
    it('strips version and resolves to def', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.resolve('data/database@1.0.0')).toBe(builtinDb);
    });

    it('strips caret version and resolves to def', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.resolve('data/database@^1.0.0')).toBe(builtinDb);
    });

    it('returns undefined for unknown type with version', () => {
      const { registry } = createRegistry(builtins(), new Map());
      expect(registry.resolve('unknown/type@1.0.0')).toBeUndefined();
    });
  });

  describe('resolveVersioned', () => {
    it('returns nodeDef and versionMatch: true when no constraint', () => {
      const { registry } = createRegistry(builtins(), new Map());
      const ref: TypeRef = { typeKey: 'data/database' };
      const result = registry.resolveVersioned(ref);
      expect(result.nodeDef).toBe(builtinDb);
      expect(result.versionMatch).toBe(true);
    });

    it('returns versionMatch: true when constraint is satisfied', () => {
      const { registry } = createRegistry(builtins(), new Map());
      const ref: TypeRef = {
        typeKey: 'data/database',
        constraint: { type: 'caret', version: { major: 1, minor: 0, patch: 0 } },
      };
      const result = registry.resolveVersioned(ref);
      expect(result.nodeDef).toBe(builtinDb);
      expect(result.versionMatch).toBe(true);
    });

    it('returns versionMatch: false when constraint is not satisfied', () => {
      const { registry } = createRegistry(builtins(), new Map());
      const ref: TypeRef = {
        typeKey: 'data/database',
        constraint: { type: 'caret', version: { major: 2, minor: 0, patch: 0 } },
      };
      const result = registry.resolveVersioned(ref);
      expect(result.nodeDef).toBe(builtinDb);
      expect(result.versionMatch).toBe(false);
    });

    it('returns nodeDef: undefined for unknown type', () => {
      const { registry } = createRegistry(builtins(), new Map());
      const ref: TypeRef = { typeKey: 'unknown/type' };
      const result = registry.resolveVersioned(ref);
      expect(result.nodeDef).toBeUndefined();
      expect(result.versionMatch).toBe(false);
    });

    it('includes lockfile entry when lockfile is provided', () => {
      const lockfile: LockfileData = {
        lockfileVersion: 1,
        resolvedAt: '2026-04-14T12:00:00Z',
        entries: {
          'data/database': { version: '1.0.0', source: 'builtin' },
        },
      };
      const { registry } = createRegistry(builtins(), new Map(), lockfile);
      const ref: TypeRef = { typeKey: 'data/database' };
      const result = registry.resolveVersioned(ref);
      expect(result.locked).toEqual({ version: '1.0.0', source: 'builtin' });
    });

    it('returns locked: undefined when no lockfile', () => {
      const { registry } = createRegistry(builtins(), new Map());
      const ref: TypeRef = { typeKey: 'data/database' };
      const result = registry.resolveVersioned(ref);
      expect(result.locked).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // createRegistry with remoteInstalled (4th parameter)
  // ---------------------------------------------------------------------------

  describe('createRegistry with remoteInstalled', () => {
    const remoteNode = makeNodeDef('community', 'k8s-deploy', {
      displayName: 'K8s Deploy',
      description: 'A community Kubernetes node',
    });
    const authoredNode = makeNodeDef('custom', 'widget', { displayName: 'Widget' });

    function remoteInstalled(): Map<string, NodeDef> {
      return new Map([['community/k8s-deploy', remoteNode]]);
    }

    it('resolves remote-installed def when not present in authored or builtins', () => {
      const { registry } = createRegistry(builtins(), new Map(), null, undefined, remoteInstalled());
      expect(registry.resolve('community/k8s-deploy')).toBe(remoteNode);
    });

    it('authored takes precedence over remoteInstalled over builtins', () => {
      // Create a conflict: same key in all three
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote Service' });
      const authoredService = makeNodeDef('compute', 'service', { displayName: 'Authored Service' });

      const ri = new Map([['compute/service', remoteService]]);
      const authored = new Map([['compute/service', authoredService]]);

      const { registry } = createRegistry(builtins(), authored, null, undefined, ri);
      // authored wins
      expect(registry.resolve('compute/service')?.metadata.displayName).toBe('Authored Service');
    });

    it('remoteInstalled takes precedence over builtins (deliberate user install)', () => {
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote Service' });
      const ri = new Map([['compute/service', remoteService]]);

      const { registry } = createRegistry(builtins(), new Map(), null, undefined, ri);
      // community install wins over builtin — explicit user action outranks shipped default
      expect(registry.resolve('compute/service')?.metadata.displayName).toBe('Remote Service');
    });

    it('allNodeDefs() / list() includes defs from all 3 sources', () => {
      const authored = new Map([['custom/widget', authoredNode]]);
      const ri = remoteInstalled();

      const { registry } = createRegistry(builtins(), authored, null, undefined, ri);
      const all = registry.list();
      // 2 builtins + 1 authored + 1 remote = 4
      expect(all).toHaveLength(4);
      const keys = all.map((d) => `${d.metadata.namespace}/${d.metadata.name}`);
      expect(keys).toContain('community/k8s-deploy');
      expect(keys).toContain('custom/widget');
      expect(keys).toContain('compute/service');
      expect(keys).toContain('data/database');
    });

    it('list(): remoteInstalled version wins over builtin for overlapping keys', () => {
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote' });
      const ri = new Map([['compute/service', remoteService]]);

      const { registry } = createRegistry(builtins(), new Map(), null, undefined, ri);
      const all = registry.list();
      // Still 2 unique entries (service deduplicated)
      expect(all).toHaveLength(2);
      const service = all.find((d) => d.metadata.name === 'service');
      expect(service?.metadata.displayName).toBe('Remote');
    });

    it('warns when remoteInstalled shadows a builtin', () => {
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote Service' });
      const ri = new Map([['compute/service', remoteService]]);

      const { warnings } = createRegistry(builtins(), new Map(), null, undefined, ri);
      expect(warnings.some((w) => w.includes('compute/service') && w.includes('community install'))).toBe(true);
    });

    it('does not warn when authored covers the same key as remoteInstalled-vs-builtin', () => {
      // authored takes precedence and emits its own override warning;
      // the community-vs-builtin loop should skip this key to avoid duplicate warnings.
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote' });
      const authoredService = makeNodeDef('compute', 'service', { displayName: 'Authored' });
      const ri = new Map([['compute/service', remoteService]]);
      const authored = new Map([['compute/service', authoredService]]);

      const { warnings } = createRegistry(builtins(), authored, null, undefined, ri);
      // only the authored-override warning should appear, not the community-vs-builtin one
      const communityOverridesBuiltin = warnings.filter(
        (w) => w.startsWith("NodeDef 'compute/service' overridden by community install"),
      );
      expect(communityOverridesBuiltin).toHaveLength(0);
    });

    it('allNodeDefs(): authored version wins for overlapping keys', () => {
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote' });
      const authoredService = makeNodeDef('compute', 'service', { displayName: 'Authored' });
      const ri = new Map([['compute/service', remoteService]]);
      const authored = new Map([['compute/service', authoredService]]);

      const { registry } = createRegistry(builtins(), authored, null, undefined, ri);
      const all = registry.list();
      // Still 2 unique entries (service deduplicated)
      expect(all).toHaveLength(2);
      const service = all.find((d) => d.metadata.name === 'service');
      expect(service?.metadata.displayName).toBe('Authored');
    });

    it('search() matches across all 3 sources', () => {
      const ri = remoteInstalled();
      const { registry } = createRegistry(builtins(), new Map(), null, undefined, ri);
      expect(registry.search('kubernetes')).toHaveLength(1);
      expect(registry.search('community')).toHaveLength(1);
    });

    it('warns when authored shadows a remoteInstalled key', () => {
      const remoteService = makeNodeDef('compute', 'service', { displayName: 'Remote Service' });
      const authoredService = makeNodeDef('compute', 'service', { displayName: 'Authored Service' });
      const ri = new Map([['compute/service', remoteService]]);
      const authored = new Map([['compute/service', authoredService]]);

      const { warnings } = createRegistry(builtins(), authored, null, undefined, ri);
      // Should warn about override (of builtin and/or remote)
      expect(warnings.some((w) => w.includes('compute/service'))).toBe(true);
    });

    it('works with undefined remoteInstalled (backwards compatible)', () => {
      const { registry } = createRegistry(builtins(), new Map(), null, undefined, undefined);
      expect(registry.list()).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // createRegistry with remoteOfficial (4th parameter)
  // ---------------------------------------------------------------------------

  describe('createRegistry with remoteOfficial', () => {
    const officialNode = makeNodeDef('compute', 'service', { displayName: 'Official Service' });
    const remoteInstalledNode = makeNodeDef('compute', 'service', { displayName: 'Remote Service' });
    const authoredNode = makeNodeDef('compute', 'service', { displayName: 'Authored Service' });

    it('remoteOfficial wins over builtins for same key', () => {
      const ro = new Map([['compute/service', officialNode]]);
      const { registry } = createRegistry(builtins(), new Map(), null, ro);
      expect(registry.resolve('compute/service')?.metadata.displayName).toBe('Official Service');
    });

    it('authored wins over remoteOfficial', () => {
      const ro = new Map([['compute/service', officialNode]]);
      const authored = new Map([['compute/service', authoredNode]]);
      const { registry } = createRegistry(builtins(), authored, null, ro);
      expect(registry.resolve('compute/service')?.metadata.displayName).toBe('Authored Service');
    });

    it('allNodeDefs() includes defs from all 4 sources', () => {
      const extraNode = makeNodeDef('custom', 'widget');
      const extraRemote = makeNodeDef('community', 'k8s-deploy');
      const ro = new Map([['compute/service', officialNode]]);
      const ri = new Map([['community/k8s-deploy', extraRemote]]);
      const authored = new Map([['custom/widget', extraNode]]);

      const { registry } = createRegistry(builtins(), authored, null, ro, ri);
      const all = registry.list();
      // compute/service (official wins), data/database (builtin), custom/widget (authored), community/k8s-deploy (remote)
      expect(all).toHaveLength(4);
      const service = all.find((d) => d.metadata.name === 'service');
      expect(service?.metadata.displayName).toBe('Official Service');
    });

    it('warns when authored shadows remoteOfficial', () => {
      const ro = new Map([['compute/service', officialNode]]);
      const authored = new Map([['compute/service', authoredNode]]);
      const { warnings } = createRegistry(builtins(), authored, null, ro);
      expect(warnings.some((w) => w.includes('compute/service'))).toBe(true);
    });

    it('remoteInstalled wins over remoteOfficial (deliberate user install)', () => {
      const ro = new Map([['compute/service', officialNode]]);
      const ri = new Map([['compute/service', remoteInstalledNode]]);
      const { registry } = createRegistry(builtins(), new Map(), null, ro, ri);
      // explicit user install outranks passive auto-sync
      expect(registry.resolve('compute/service')?.metadata.displayName).toBe('Remote Service');
    });

    it('warns when remoteInstalled shadows remoteOfficial', () => {
      const ro = new Map([['compute/service', officialNode]]);
      const ri = new Map([['compute/service', remoteInstalledNode]]);
      const { warnings } = createRegistry(builtins(), new Map(), null, ro, ri);
      expect(warnings.some(
        (w) => w.includes('compute/service') && w.includes('community install') && w.includes('official'),
      )).toBe(true);
    });
  });

  describe('a newer fallback beats an older official copy', () => {
    const key = 'compute/service';
    const run = (official: string, builtin: string) => {
      const ro = new Map([[key, makeNodeDef('compute', 'service', { displayName: 'Official', version: official })]]);
      const bi = new Map([[key, makeNodeDef('compute', 'service', { displayName: 'Builtin', version: builtin })]]);
      const { registry } = createRegistry(bi, new Map(), null, ro);
      const listed = registry.list().filter((d) => `${d.metadata.namespace}/${d.metadata.name}` === key);
      expect(listed).toHaveLength(1);
      // list() and resolve() agree on the winner
      expect(listed[0]).toBe(registry.resolve(key));
      expect(registry.resolveVersioned({ typeKey: key }).nodeDef).toBe(registry.resolve(key));
      return registry.resolve(key)?.metadata.displayName;
    };

    it('built-in 1.1.0 beats official 1.0.0', () => expect(run('1.0.0', '1.1.0')).toBe('Builtin'));
    it('official 1.2.0 beats built-in 1.1.0', () => expect(run('1.2.0', '1.1.0')).toBe('Official'));
    it('equal versions keep the official copy', () => expect(run('1.1.0', '1.1.0')).toBe('Official'));
    it('an unparseable official version keeps the official copy', () => expect(run('next', '1.1.0')).toBe('Official'));
    it('an unparseable fallback version keeps the official copy', () => expect(run('1.0.0', 'next')).toBe('Official'));

    it('search finds the winner only', () => {
      const ro = new Map([[key, makeNodeDef('compute', 'service', { description: 'official', version: '1.0.0' })]]);
      const bi = new Map([[key, makeNodeDef('compute', 'service', { description: 'builtin', version: '1.1.0' })]]);
      const { registry } = createRegistry(bi, new Map(), null, ro);
      expect(registry.search('official')).toHaveLength(0);
      expect(registry.listByNamespace('compute')[0].metadata.description).toBe('builtin');
    });

    it('remote-installed is not affected by a newer built-in', () => {
      const ri = new Map([[key, makeNodeDef('compute', 'service', { displayName: 'Installed', version: '1.0.0' })]]);
      const bi = new Map([[key, makeNodeDef('compute', 'service', { version: '9.0.0' })]]);
      const { registry } = createRegistry(bi, new Map(), null, undefined, ri);
      expect(registry.resolve(key)?.metadata.displayName).toBe('Installed');
    });
  });
});
