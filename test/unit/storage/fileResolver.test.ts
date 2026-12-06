import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { Canvas } from '@/types';
import { loadCanvasFile, loadProject, ProjectLoadError, saveCanvas, ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { contentHash } from '@/storage/contentHash';

function yamlOf(data: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas(data as any);
}

describe('loadCanvasFile', () => {
  it.each(['../x.yaml', 'a/b.yaml', 'x.yml', 'svc-api', '/etc/x.yaml', '.hidden.yaml'])(
    'refuses ref %j with ref-invalid and reads nothing',
    async (ref) => {
      const fs = new InMemoryFileSystem();
      const reads: string[] = [];
      const read = fs.readFile.bind(fs);
      fs.readFile = async (p) => (reads.push(p), read(p));
      const result = await loadCanvasFile(fs, ref, '.archcanvas/main.yaml', Canvas);
      expect(result).toEqual({
        issue: {
          code: 'ref-invalid',
          severity: 'error',
          file: '.archcanvas/main.yaml',
          message: `Ref '${ref}' must be a file name ending in .yaml inside .archcanvas/ (no folders).`,
          target: ref,
        },
      });
      expect(reads).toEqual([]);
    },
  );
});

describe('loadProject ref names', () => {
  it('keeps the node and reports ref-invalid for a ref outside .archcanvas', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [{ id: 'svc', ref: '../x.yaml' }],
      }),
      'x.yaml': yamlOf({ id: 'x', type: 'compute/service' }),
    });
    const project = await loadProject(fs);
    expect(project.errors.map((e) => e.code)).toEqual(['ref-invalid']);
    expect(project.root.data.nodes).toHaveLength(1);
    expect(project.canvases.size).toBe(1);
  });
});

describe('loadProject', () => {
  let fs: InMemoryFileSystem;

  beforeEach(() => {
    fs = new InMemoryFileSystem();
  });

  it('loads a simple project with no refs', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [{ id: 'svc-api', type: 'compute/service' }],
      }),
    });

    const project = await loadProject(fs);
    expect(project.root.data.project?.name).toBe('Test');
    expect(project.root.data.nodes).toHaveLength(1);
    expect(project.canvases.has(ROOT_CANVAS_KEY)).toBe(true);
    expect(project.errors).toHaveLength(0);
  });

  it('resolves ref nodes to subsystem files', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [
          { id: 'svc-api', ref: 'svc-api.yaml' },
          { id: 'db', type: 'data/database' },
        ],
      }),
      '.archcanvas/svc-api.yaml': yamlOf({
        id: 'svc-api',
        type: 'compute/service',
        displayName: 'API Service',
        nodes: [{ id: 'handler', type: 'compute/function' }],
      }),
    });

    const project = await loadProject(fs);
    expect(project.canvases.has('svc-api')).toBe(true);
    expect(project.canvases.get('svc-api')?.data.displayName).toBe('API Service');
    expect(project.errors).toHaveLength(0);
  });

  it('resolves nested refs recursively', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [{ id: 'svc-api', ref: 'svc-api.yaml' }],
      }),
      '.archcanvas/svc-api.yaml': yamlOf({
        id: 'svc-api',
        type: 'compute/service',
        nodes: [{ id: 'internal', ref: 'internal.yaml' }],
      }),
      '.archcanvas/internal.yaml': yamlOf({
        id: 'internal',
        type: 'compute/function',
        nodes: [{ id: 'leaf', type: 'compute/function' }],
      }),
    });

    const project = await loadProject(fs);
    expect(project.canvases.has('svc-api')).toBe(true);
    expect(project.canvases.has('internal')).toBe(true);
  });

  it('collects error for missing ref file', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [{ id: 'missing', ref: 'missing-service.yaml' }],
      }),
    });

    const project = await loadProject(fs);
    expect(project.errors).toHaveLength(1);
    expect(project.errors[0].code).toBe('ref-load-failed');
    expect(project.errors[0].file).toBe('.archcanvas/main.yaml');
    expect(project.errors[0].message).toContain('missing-service');
  });

  it('detects circular refs and collects error', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [{ id: 'a', ref: 'a.yaml' }],
      }),
      '.archcanvas/a.yaml': yamlOf({
        id: 'a',
        type: 'compute/service',
        nodes: [{ id: 'b', ref: 'b.yaml' }],
      }),
      '.archcanvas/b.yaml': yamlOf({
        id: 'b',
        type: 'compute/service',
        nodes: [{ id: 'a-again', ref: 'a.yaml' }],
      }),
    });

    const project = await loadProject(fs);
    const circularError = project.errors.find((e) => e.code === 'ref-cycle');
    expect(circularError).toBeDefined();
  });

  it('handles diamond dependencies without false circular error', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [
          { id: 'a', ref: 'a.yaml' },
          { id: 'b', ref: 'b.yaml' },
        ],
      }),
      '.archcanvas/a.yaml': yamlOf({
        id: 'a',
        type: 'compute/service',
        nodes: [{ id: 'shared', ref: 'shared.yaml' }],
      }),
      '.archcanvas/b.yaml': yamlOf({
        id: 'b',
        type: 'compute/service',
        nodes: [{ id: 'shared-again', ref: 'shared.yaml' }],
      }),
      '.archcanvas/shared.yaml': yamlOf({
        id: 'shared',
        type: 'data/database',
      }),
    });

    const project = await loadProject(fs);
    expect(project.canvases.has('shared')).toBe(true);
    expect(project.errors).toHaveLength(0);
  });

  it('loads canvas from ref with .yaml suffix without double extension', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [{ id: 'svc-api', ref: 'svc-api.yaml' }],
      }),
      '.archcanvas/svc-api.yaml': yamlOf({
        type: 'compute/service',
        displayName: 'API Service',
        nodes: [],
        edges: [],
      }),
    });
    const project = await loadProject(fs);
    expect(project.errors).toHaveLength(0);
    expect(project.canvases.has('svc-api')).toBe(true);
  });

  it('validates @<ref-node-id>/<node-id> edges at load time', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [
          { id: 'svc-api', ref: 'svc-api.yaml' },
          { id: 'db', type: 'data/database' },
        ],
        edges: [
          { from: { node: '@svc-api/handler' }, to: { node: 'db' } },
        ],
      }),
      '.archcanvas/svc-api.yaml': yamlOf({
        type: 'compute/service',
        nodes: [{ id: 'handler', type: 'compute/function' }],
        edges: [],
      }),
    });
    const project = await loadProject(fs);
    expect(project.errors).toHaveLength(0);
  });

  it('reports error for invalid node in cross-scope ref', async () => {
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
        nodes: [
          { id: 'svc-api', ref: 'svc-api.yaml' },
          { id: 'db', type: 'data/database' },
        ],
        edges: [
          { from: { node: '@svc-api/nonexistent' }, to: { node: 'db' } },
        ],
      }),
      '.archcanvas/svc-api.yaml': yamlOf({
        type: 'compute/service',
        nodes: [{ id: 'handler', type: 'compute/function' }],
        edges: [],
      }),
    });
    const project = await loadProject(fs);
    expect(project.errors.length).toBeGreaterThan(0);
    expect(project.errors[0].code).toBe('cross-scope-ref-unresolved');
    expect(project.errors[0].message).toContain('nonexistent');
  });
});

describe('loadProject typed issues', () => {
  const main = (nodes: unknown[], edges: unknown[] = []) =>
    yamlOf({ project: { name: 'T' }, nodes, edges });
  const sub = yamlOf({ type: 'compute/service', nodes: [] });

  it.each([
    [
      'a missing ref node in @ref/node',
      {
        '.archcanvas/main.yaml': main(
          [{ id: 'db', type: 'data/database' }],
          [{ from: { node: '@ghost/x' }, to: { node: 'db' } }],
        ),
      },
      'cross-scope-ref-unresolved',
      '.archcanvas/main.yaml',
    ],
    [
      'an unloaded ref canvas in @ref/node',
      {
        '.archcanvas/main.yaml': main(
          [{ id: 'svc', ref: 'svc.yaml' }, { id: 'db', type: 'data/database' }],
          [{ from: { node: '@svc/x' }, to: { node: 'db' } }],
        ),
        '.archcanvas/svc.yaml': 'a: [unclosed',
      },
      'file-unparseable',
      '.archcanvas/svc.yaml',
    ],
    [
      'an unparseable subsystem',
      {
        '.archcanvas/main.yaml': main([{ id: 'svc', ref: 'svc.yaml' }]),
        '.archcanvas/svc.yaml': 'a: [unclosed',
      },
      'file-unparseable',
      '.archcanvas/svc.yaml',
    ],
    [
      'conflict markers in a subsystem',
      {
        '.archcanvas/main.yaml': main([{ id: 'svc', ref: 'svc.yaml' }]),
        '.archcanvas/svc.yaml': 'nodes: []\n<<<<<<< HEAD\n=======\n>>>>>>> x\n',
      },
      'file-unparseable',
      '.archcanvas/svc.yaml',
    ],
    [
      'a schema-invalid subsystem',
      {
        '.archcanvas/main.yaml': main([{ id: 'svc', ref: 'svc.yaml' }]),
        '.archcanvas/svc.yaml': 'nodes: 5\n',
      },
      'file-invalid',
      '.archcanvas/svc.yaml',
    ],
    [
      'an unsupported-version subsystem',
      {
        '.archcanvas/main.yaml': main([{ id: 'svc', ref: 'svc.yaml' }]),
        '.archcanvas/svc.yaml': 'apiVersion: v9\nnodes: 5\n',
      },
      'version-unsupported',
      '.archcanvas/svc.yaml',
    ],
  ])('%s', async (_n, files, code, file) => {
    const fs = new InMemoryFileSystem();
    fs.seed(files);
    const project = await loadProject(fs);
    expect(project.errors[0].code).toBe(code);
    expect(project.errors[0].file).toBe(file);
    expect(project.errors[0].severity).toBe('error');
  });

  it('an empty subsystem file is file-invalid and the other canvases still load', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': main([
        { id: 'empty', ref: 'empty.yaml' },
        { id: 'ok', ref: 'ok.yaml' },
      ]),
      '.archcanvas/empty.yaml': '',
      '.archcanvas/ok.yaml': sub,
    });
    const project = await loadProject(fs);
    expect(project.errors).toHaveLength(1);
    expect(project.errors[0].code).toBe('file-invalid');
    expect(project.errors[0].file).toBe('.archcanvas/empty.yaml');
    expect(project.canvases.has('ok')).toBe(true);
    expect(project.canvases.has('empty')).toBe(false);
  });

  it('an unsupported-version subsystem is skipped, not thrown', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': main([{ id: 'svc', ref: 'svc.yaml' }]),
      '.archcanvas/svc.yaml': 'apiVersion: v9\n',
    });
    const project = await loadProject(fs);
    expect(project.canvases.has('svc')).toBe(false);
  });

  it.each([
    ['missing', {}, 'missing'],
    ['unparseable', { '.archcanvas/main.yaml': 'a: [unclosed' }, 'unparseable'],
    ['invalid', { '.archcanvas/main.yaml': 'nodes: 5\n' }, 'invalid'],
    ['v9', { '.archcanvas/main.yaml': 'apiVersion: v9\n' }, 'version-unsupported'],
  ])('main.yaml %s rejects with ProjectLoadError', async (_n, files, reason) => {
    const fs = new InMemoryFileSystem();
    fs.seed(files);
    const err = await loadProject(fs).catch((e) => e);
    expect(err).toBeInstanceOf(ProjectLoadError);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('project-unloadable');
    expect(err.reason).toBe(reason);
  });

  it('v0 and v1 canvases both load', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': 'apiVersion: v1\nproject:\n  name: T\nnodes:\n  - id: svc\n    ref: svc.yaml\n',
      '.archcanvas/svc.yaml': sub,
    });
    const project = await loadProject(fs);
    expect(project.errors).toHaveLength(0);
    expect(project.root.data.apiVersion).toBe('v1');
    expect(project.canvases.has('svc')).toBe(true);
  });

  it('a diamond gives no issue', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': main([
        { id: 'a', ref: 'shared.yaml' },
        { id: 'b', ref: 'shared.yaml' },
      ]),
      '.archcanvas/shared.yaml': sub,
    });
    expect((await loadProject(fs)).errors).toHaveLength(0);
  });
});

describe('loadProject byFile', () => {
  it('keeps two canvases whose ref nodes share an id in different parents', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'T' },
        nodes: [{ id: 'orders', ref: 'orders.yaml' }, { id: 'users', ref: 'users.yaml' }],
      }),
      '.archcanvas/orders.yaml': yamlOf({ nodes: [{ id: 'db', ref: 'orders-db.yaml' }] }),
      '.archcanvas/users.yaml': yamlOf({ nodes: [{ id: 'db', ref: 'users-db.yaml' }] }),
      '.archcanvas/orders-db.yaml': yamlOf({ nodes: [{ id: 'pg', type: 'data/database' }] }),
      '.archcanvas/users-db.yaml': yamlOf({ nodes: [{ id: 'pg2', type: 'data/database' }] }),
    });
    const project = await loadProject(fs);
    expect(project.errors).toEqual([]);
    expect([...project.byFile.keys()].sort()).toEqual([
      '.archcanvas/main.yaml',
      '.archcanvas/orders-db.yaml',
      '.archcanvas/orders.yaml',
      '.archcanvas/users-db.yaml',
      '.archcanvas/users.yaml',
    ]);
    expect(project.byFile.get('.archcanvas/main.yaml')).toBe(project.root);
  });

  it('resolves @ref/node through the second parent of a diamond', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'T' },
        nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }],
      }),
      '.archcanvas/a.yaml': yamlOf({ nodes: [{ id: 's1', ref: 'shared.yaml' }] }),
      '.archcanvas/b.yaml': yamlOf({
        nodes: [{ id: 's2', ref: 'shared.yaml' }, { id: 'client', type: 'compute/worker' }],
        edges: [{ from: { node: 'client' }, to: { node: '@s2/w' } }],
      }),
      '.archcanvas/shared.yaml': yamlOf({ nodes: [{ id: 'w', type: 'compute/worker' }] }),
    });
    const project = await loadProject(fs);
    expect(project.errors).toEqual([]);
    expect(project.byFile.has('.archcanvas/shared.yaml')).toBe(true);
  });

  it('still reports a missing node behind the second parent of a diamond', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'T' },
        nodes: [{ id: 's1', ref: 'shared.yaml' }, { id: 'b', ref: 'b.yaml' }],
      }),
      '.archcanvas/b.yaml': yamlOf({
        nodes: [{ id: 's2', ref: 'shared.yaml' }, { id: 'client', type: 'compute/worker' }],
        edges: [{ from: { node: 'client' }, to: { node: '@s2/nope' } }],
      }),
      '.archcanvas/shared.yaml': yamlOf({ nodes: [{ id: 'w', type: 'compute/worker' }] }),
    });
    const project = await loadProject(fs);
    expect(project.errors.map((e) => [e.code, e.file])).toEqual([['cross-scope-ref-unresolved', '.archcanvas/b.yaml']]);
    expect(project.errors[0].message).toContain("'nope'");
  });
});

describe('saveCanvas', () => {
  it('writes canvas back to the file system', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'Test' },
      }),
    });

    const project = await loadProject(fs);
    // Mutate data
    project.root.data.project!.name = 'Updated';

    await saveCanvas(fs, project.root);

    const written = await fs.readFile('.archcanvas/main.yaml');
    expect(written).toContain('Updated');
  });
});

describe('loadProject: a canvas that failed to load', () => {
  it.each([
    ['unparseable', { '.archcanvas/svc.yaml': 'nodes:\n  - id: worker\n  bad: [\n' }, 'file-unparseable'],
    ['missing', {}, 'ref-load-failed'],
  ])('a ref target that is %s gives one issue, not a cross-scope cascade', async (_n, extra, code) => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': yamlOf({
        project: { name: 'T' },
        nodes: [{ id: 'api', type: 'compute/service' }, { id: 'svc', ref: 'svc.yaml' }],
        edges: [{ from: { node: 'api' }, to: { node: '@svc/worker' } }],
      }),
      ...extra,
    });
    const project = await loadProject(fs);
    expect(project.errors.map((e) => e.code)).toEqual([code]);
  });
});

describe('loadProject with an extending root', () => {
  const patchRoot = `apiVersion: v1
extends: core
projects: { core: { path: ../base } }
nodes:
  - id: api
    displayName: Edge API
    custom-field: kept
edges:
  - from: { node: api }
    to: { node: db }
`;

  it('parses an extending project with PatchCanvas and exposes extends', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': patchRoot,
      '.archcanvas/sub.yaml': 'nodes:\n  - id: only-id\n',
    });
    // the root refs nothing; a typeless entry must still load
    const project = await loadProject(fs);
    expect(project.extends).toBe('core');
    expect(project.errors).toHaveLength(0);
    expect(project.root.data.nodes?.[0]).toMatchObject({ id: 'api' });
  });

  it('parses ref files with PatchCanvas too', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': 'extends: core\nnodes:\n  - id: sub\n    ref: sub.yaml\n',
      '.archcanvas/sub.yaml': 'nodes:\n  - id: typeless\n    displayName: X\n',
    });
    const project = await loadProject(fs);
    expect(project.errors).toHaveLength(0);
    expect(project.canvases.get('sub')?.data.nodes?.[0]?.id).toBe('typeless');
  });

  it('still rejects typeless nodes when there is no extends', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/main.yaml': 'nodes:\n  - id: typeless\n' });
    await expect(loadProject(fs)).rejects.toBeInstanceOf(ProjectLoadError);
  });

  it('leaves extends unset for a plain project', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/main.yaml': yamlOf({ project: { name: 'P' } }) });
    expect((await loadProject(fs)).extends).toBeUndefined();
  });
});

describe('disk hashes', () => {
  it("loadProject records each file's diskHash", async () => {
    const fs = new InMemoryFileSystem();
    const main = yamlOf({ project: { name: 'T' }, nodes: [{ id: 'svc-api', ref: 'svc-api.yaml' }] });
    const sub = yamlOf({ nodes: [{ id: 'x', type: 'compute/service' }] });
    fs.seed({ '.archcanvas/main.yaml': main, '.archcanvas/svc-api.yaml': sub });

    const project = await loadProject(fs);
    expect(project.root.diskHash).toBe(contentHash(main));
    expect(project.byFile.get('.archcanvas/svc-api.yaml')!.diskHash).toBe(contentHash(sub));
  });

  it('saveCanvas returns the hash of what it wrote', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ '.archcanvas/main.yaml': yamlOf({ project: { name: 'T' }, nodes: [] }) });
    const project = await loadProject(fs);
    const canvas = project.root;
    expect(await saveCanvas(fs, canvas)).toBe(contentHash(await fs.readFile(canvas.filePath)));
  });
});
