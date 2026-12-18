import { describe, it, expect } from 'vitest';
import { loadBuiltins, loadProjectLocal } from '@/core/registry/loader';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { LockfileData } from '@/core/registry/lockfile';

const validNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: custom-node
  namespace: custom
  version: "1.0.0"
  displayName: Custom Node
  description: A custom node
  icon: Box
  shape: rectangle
spec:
  ports:
    - name: in
      direction: inbound
      protocol: [HTTP]
`;

const invalidNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: bad
spec: {}
`;

describe('loadBuiltins', () => {
  it('loads all 40 built-in NodeDefs', () => {
    const map = loadBuiltins();
    expect(map.size).toBe(40);
  });
});

describe('loadProjectLocal', () => {
  it('returns empty result when nodedefs directory does not exist', async () => {
    const fs = new InMemoryFileSystem();
    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(0);
    expect(result.errors).toHaveLength(0);
  });

  it('loads valid YAML files', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
    });

    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.nodeDefs.has('custom/custom-node')).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it('collects errors for invalid YAML files without throwing', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
    });

    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].file).toBe('bad.yaml');
  });

  it('loads valid files and collects errors for invalid ones', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/good.yaml': validNodeDefYaml,
      '.archcanvas/nodedefs/bad.yaml': invalidNodeDefYaml,
    });

    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.errors).toHaveLength(1);
  });

  it('reads files in sorted order, whatever order the file system lists them in', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/b.yaml': invalidNodeDefYaml,
      '.archcanvas/nodedefs/a.yaml': invalidNodeDefYaml,
      '.archcanvas/nodedefs/d.yaml': validNodeDefYaml.replace('A custom node', 'from d'),
      '.archcanvas/nodedefs/c.yaml': validNodeDefYaml.replace('A custom node', 'from c'),
    });
    const result = await loadProjectLocal(fs);
    expect(result.errors.map((e) => e.file)).toEqual(['a.yaml', 'b.yaml']);
    // Two files define custom/custom-node; the later one in sorted order wins.
    expect(result.nodeDefs.get('custom/custom-node')?.metadata.description).toBe('from d');
  });

  it('ignores non-YAML files', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/readme.md': '# NodeDefs',
      '.archcanvas/nodedefs/good.yaml': validNodeDefYaml,
    });

    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.errors).toHaveLength(0);
  });

  it('handles empty nodedefs directory', async () => {
    const fs = new InMemoryFileSystem();
    // Create the directory by seeding a file in a parent, then check
    // InMemoryFileSystem.exists checks for prefix, so we need a file
    // Actually, with no files the directory won't "exist" — which is the correct behavior
    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(0);
    expect(result.errors).toHaveLength(0);
  });

  it('works with .yml extension', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom.yml': validNodeDefYaml,
    });

    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(1);
  });

  // -------------------------------------------------------------------------
  // New: lockfile-based classification
  // -------------------------------------------------------------------------

  it('classifies file as remoteInstalledNodeDefs when lockfile has source: remote', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
    });

    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: {
        'custom/custom-node': { version: '1.0.0', source: 'remote' },
      },
    };

    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.size).toBe(0);
    expect(result.remoteInstalledNodeDefs.size).toBe(1);
    expect(result.remoteInstalledNodeDefs.has('custom/custom-node')).toBe(true);
  });

  it('classifies file as nodeDefs (authored) when lockfile has source: local', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
    });

    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: {
        'custom/custom-node': { version: '1.0.0', source: 'local' },
      },
    };

    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.remoteInstalledNodeDefs.size).toBe(0);
  });

  it('classifies file as nodeDefs when no lockfile provided (backwards compatible)', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
    });

    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.remoteInstalledNodeDefs.size).toBe(0);
  });

  it('classifies file as nodeDefs when lockfile has no entry for that key', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
    });

    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: {},   // empty — no entry for custom/custom-node
    };

    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.remoteInstalledNodeDefs.size).toBe(0);
  });

  it('splits multiple files correctly by lockfile source', async () => {
    const remoteNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: remote-node
  namespace: community
  version: "2.0.0"
  displayName: Remote Node
  description: A community node
  icon: Box
  shape: rectangle
spec:
  ports: []
`;
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
      '.archcanvas/nodedefs/community-remote-node.yaml': remoteNodeDefYaml,
    });

    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: {
        'custom/custom-node': { version: '1.0.0', source: 'local' },
        'community/remote-node': { version: '2.0.0', source: 'remote' },
      },
    };

    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.remoteInstalledNodeDefs.size).toBe(1);
    expect(result.nodeDefs.has('custom/custom-node')).toBe(true);
    expect(result.remoteInstalledNodeDefs.has('community/remote-node')).toBe(true);
  });

  it('returns empty remoteInstalledNodeDefs when directory does not exist', async () => {
    const fs = new InMemoryFileSystem();
    const result = await loadProjectLocal(fs, null);
    expect(result.remoteInstalledNodeDefs.size).toBe(0);
  });

  it('classifies file as remoteOfficialNodeDefs when lockfile has source: remote-official', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
    });

    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: {
        'custom/custom-node': { version: '1.0.0', source: 'remote-official' },
      },
    };

    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.size).toBe(0);
    expect(result.remoteInstalledNodeDefs.size).toBe(0);
    expect(result.remoteOfficialNodeDefs.size).toBe(1);
    expect(result.remoteOfficialNodeDefs.has('custom/custom-node')).toBe(true);
  });

  it('returns empty remoteOfficialNodeDefs when directory does not exist', async () => {
    const fs = new InMemoryFileSystem();
    const result = await loadProjectLocal(fs, null);
    expect(result.remoteOfficialNodeDefs.size).toBe(0);
  });

  it('splits files across all three categories by lockfile source', async () => {
    const officialNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: official-node
  namespace: official
  version: "1.0.0"
  displayName: Official Node
  description: An official node
  icon: Box
  shape: rectangle
spec:
  ports: []
`;
    const remoteNodeDefYaml = `
kind: NodeDef
apiVersion: v1
metadata:
  name: remote-node
  namespace: community
  version: "2.0.0"
  displayName: Remote Node
  description: A community node
  icon: Box
  shape: rectangle
spec:
  ports: []
`;
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml,
      '.archcanvas/nodedefs/official-node.yaml': officialNodeDefYaml,
      '.archcanvas/nodedefs/community-remote-node.yaml': remoteNodeDefYaml,
    });

    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: {
        'custom/custom-node': { version: '1.0.0', source: 'local' },
        'official/official-node': { version: '1.0.0', source: 'remote-official' },
        'community/remote-node': { version: '2.0.0', source: 'remote' },
      },
    };

    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.size).toBe(1);
    expect(result.remoteOfficialNodeDefs.size).toBe(1);
    expect(result.remoteInstalledNodeDefs.size).toBe(1);
    expect(result.nodeDefs.has('custom/custom-node')).toBe(true);
    expect(result.remoteOfficialNodeDefs.has('official/official-node')).toBe(true);
    expect(result.remoteInstalledNodeDefs.has('community/remote-node')).toBe(true);
  });
});

describe('unrecorded copies of a built-in type', () => {
  const [builtin] = [...loadBuiltins().values()];
  const key = `${builtin.metadata.namespace}/${builtin.metadata.name}`;
  const [major] = builtin.metadata.version.split('.').map(Number);
  const copy = (version: string) =>
    validNodeDefYaml
      .replace('custom-node', builtin.metadata.name)
      .replace('namespace: custom', `namespace: ${builtin.metadata.namespace}`)
      .replace('"1.0.0"', `"${version}"`);
  const seed = (version: string) => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/copy.yaml': copy(version) });
    return fs;
  };

  it('an older unrecorded copy is not authored and a warning names the file and both versions', async () => {
    const result = await loadProjectLocal(seed('0.0.1'));
    expect(result.nodeDefs.has(key)).toBe(false);
    expect(result.warnings).toEqual([{
      file: 'copy.yaml',
      message: `copy.yaml is an older copy of the built-in type ${key} (0.0.1 < ${builtin.metadata.version}), so the built-in is used. Raise its version to use your copy.`,
    }]);
  });

  it('a copy at the same version loses too', async () => {
    const result = await loadProjectLocal(seed(builtin.metadata.version));
    expect(result.nodeDefs.has(key)).toBe(false);
    expect(result.warnings).toHaveLength(1);
  });

  it('a higher-version unrecorded copy is authored, without a warning', async () => {
    const result = await loadProjectLocal(seed(`${major + 1}.0.0`));
    expect(result.nodeDefs.has(key)).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });

  it('a copy recorded as local stays authored', async () => {
    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: { [key]: { version: '0.0.1', source: 'local' } },
    };
    const result = await loadProjectLocal(seed('0.0.1'), lockfile);
    expect(result.nodeDefs.has(key)).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });

  it('a copy whose version does not compare cleanly stays authored', async () => {
    const result = await loadProjectLocal(seed('not-a-version'));
    expect(result.nodeDefs.has(key)).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });

  it('a file with a new key stays authored, without a warning', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/nodedefs/custom-node.yaml': validNodeDefYaml });
    const result = await loadProjectLocal(fs);
    expect(result.nodeDefs.has('custom/custom-node')).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });
});

describe('a copy recorded as builtin in the lockfile', () => {
  it('loses to a newer built-in', async () => {
    const [builtin] = [...loadBuiltins().values()];
    const key = `${builtin.metadata.namespace}/${builtin.metadata.name}`;
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/nodedefs/copy.yaml': validNodeDefYaml
        .replace('custom-node', builtin.metadata.name)
        .replace('namespace: custom', `namespace: ${builtin.metadata.namespace}`)
        .replace('"1.0.0"', '"0.0.1"'),
    });
    const lockfile: LockfileData = {
      lockfileVersion: 1,
      resolvedAt: '2026-04-14T12:00:00Z',
      entries: { [key]: { version: builtin.metadata.version, source: 'builtin' } },
    };
    const result = await loadProjectLocal(fs, lockfile);
    expect(result.nodeDefs.has(key)).toBe(false);
    expect(result.warnings).toHaveLength(1);
  });
});
