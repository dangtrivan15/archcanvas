import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject, type ResolvedProject, type LoadedCanvas } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

async function indexOf(files: Record<string, Record<string, unknown>>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`.archcanvas/${p}`, y(d)])));
  return buildProjectIndex(await loadProject(fs));
}

describe('buildProjectIndex', () => {
  it('a root-only project indexes main:<id> for every node', async () => {
    const idx = await indexOf({
      'main.yaml': {
        project: { name: 'T' },
        nodes: [{ id: 'api', type: 'compute/service' }, { id: 'db', type: 'data/database' }],
        edges: [{ from: { node: 'api' }, to: { node: 'db' } }],
      },
    });
    expect([...idx.nodes.keys()].sort()).toEqual(['main:api', 'main:db']);
    expect(idx.edges).toHaveLength(1);
    expect(idx.edges[0]).toMatchObject({ canvas: 'main', from: 'main:api', to: 'main:db' });
    expect(idx.scopeChains('main:api')).toEqual([['main:api', 'main']]);
  });

  it('nested subsystems: scopeChains(svc:worker)', async () => {
    const idx = await indexOf({
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'svc', ref: 'svc.yaml' }] },
      'svc.yaml': { nodes: [{ id: 'worker', type: 'compute/worker' }] },
    });
    expect(idx.scopeChains('svc:worker')).toEqual([['svc:worker', 'svc', 'main']]);
  });

  it('a hand-named ref node: scopeKey maps to the file name', async () => {
    const idx = await indexOf({
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'orders', ref: 'svc-orders.yaml' }] },
      'svc-orders.yaml': { nodes: [{ id: 'worker', type: 'compute/worker' }] },
    });
    expect(idx.scopeKey('main:orders')).toBe('svc-orders');
    expect(idx.scopeKey('svc-orders:worker')).toBe('svc-orders:worker');
  });

  it('a diamond yields two chains', async () => {
    const idx = await indexOf({
      'main.yaml': {
        project: { name: 'T' },
        nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }],
      },
      'a.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
      'b.yaml': { nodes: [{ id: 'shared', ref: 'shared.yaml' }] },
      'shared.yaml': { nodes: [{ id: 'leaf', type: 'compute/service' }] },
    });
    expect(idx.scopeChains('shared:leaf').sort()).toEqual([
      ['shared:leaf', 'shared', 'a', 'main'],
      ['shared:leaf', 'shared', 'b', 'main'],
    ]);
  });

  it('resolves cross-scope endpoints; unresolved ones are null', async () => {
    const idx = await indexOf({
      'main.yaml': {
        project: { name: 'T' },
        nodes: [{ id: 'orders', ref: 'svc-orders.yaml' }, { id: 'db', type: 'data/database' }],
        edges: [{ from: { node: 'db' }, to: { node: 'nope' } }],
      },
      'svc-orders.yaml': { nodes: [{ id: 'worker', type: 'compute/worker' }] },
    });
    expect(idx.resolveEndpoint('main', '@orders/worker')).toBe('svc-orders:worker');
    expect(idx.resolveEndpoint('main', '@orders/missing')).toBeNull();
    expect(idx.resolveEndpoint('main', 'nope')).toBeNull();
    expect(idx.resolveEndpoint('main', 'orders')).toBe('main:orders');
    expect(idx.edges[0]).toMatchObject({ from: 'main:db', to: null });
  });

  it('indexes every canvas when two parents use the same ref-node id', async () => {
    const idx = await indexOf({
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'orders', ref: 'orders.yaml' }, { id: 'users', ref: 'users.yaml' }] },
      'orders.yaml': { nodes: [{ id: 'db', ref: 'orders-db.yaml' }] },
      'users.yaml': { nodes: [{ id: 'db', ref: 'users-db.yaml' }] },
      'orders-db.yaml': { nodes: [{ id: 'pg', type: 'data/database' }] },
      'users-db.yaml': { nodes: [{ id: 'pg2', type: 'data/database' }] },
    });
    expect([...idx.canvases.keys()].sort()).toEqual(['main', 'orders', 'orders-db', 'users', 'users-db']);
    expect(idx.nodes.has('orders-db:pg')).toBe(true);
    expect(idx.nodes.get('orders:db')?.childCanvas).toBe('orders-db');
    expect(idx.nodes.get('users:db')?.childCanvas).toBe('users-db');
  });

  it('resolves @ref/node through either parent of a diamond', async () => {
    const idx = await indexOf({
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'b', ref: 'b.yaml' }] },
      'a.yaml': { nodes: [{ id: 's1', ref: 'shared.yaml' }] },
      'b.yaml': {
        nodes: [{ id: 's2', ref: 'shared.yaml' }, { id: 'client', type: 'compute/worker' }],
        edges: [{ from: { node: 'client' }, to: { node: '@s2/w' } }],
      },
      'shared.yaml': { nodes: [{ id: 'w', type: 'compute/worker' }] },
    });
    expect(idx.resolveEndpoint('a', '@s1/w')).toBe('shared:w');
    expect(idx.edges).toEqual([expect.objectContaining({ canvas: 'b', from: 'b:client', to: 'shared:w' })]);
  });

  it('names the canvases that failed to load', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({
      '.archcanvas/main.yaml': y({
        project: { name: 'T' },
        nodes: [
          { id: 'api', type: 'compute/service' },
          { id: 'svc', ref: 'svc.yaml' },
          { id: 'gone', ref: 'gone.yaml' },
          { id: 'ok', ref: 'ok.yaml' },
        ],
      }),
      '.archcanvas/svc.yaml': 'nodes: [unclosed',
      '.archcanvas/ok.yaml': y({ nodes: [{ id: 'w', type: 'compute/worker' }] }),
    });
    const idx = buildProjectIndex(await loadProject(fs));
    expect([...idx.failedCanvases].sort()).toEqual(['gone', 'svc']);
    expect(idx.inFailedCanvas('svc:worker')).toBe(true);
    expect(idx.inFailedCanvas('svc')).toBe(true);
    expect(idx.inFailedCanvas('main:svc')).toBe(true);
    expect(idx.inFailedCanvas('main:api')).toBe(false);
    expect(idx.inFailedCanvas('main:ok')).toBe(false);
    expect(idx.inFailedCanvas('ok:w')).toBe(false);
  });

  it('the chain of a ref-node address starts at its child canvas', async () => {
    const idx = await indexOf({
      'main.yaml': { project: { name: 'T' }, nodes: [{ id: 'orders', ref: 'svc-orders.yaml' }] },
      'svc-orders.yaml': { nodes: [] },
    });
    expect(idx.scopeChains('main:orders')).toEqual([['svc-orders', 'main']]);
  });

  it("a parent cycle doesn't loop", () => {
    const mk = (file: string, id: string, ref: string): LoadedCanvas => ({
      filePath: `.archcanvas/${file}`,
      data: { nodes: [{ id, ref }, { id: 'leaf', type: 'x/y' }] },
      doc: undefined,
    } as LoadedCanvas);
    const a = mk('a.yaml', 'toB', 'b.yaml');
    const b = mk('b.yaml', 'toA', 'a.yaml');
    const project: ResolvedProject = {
      root: a,
      canvases: new Map([['__root__', a], ['toB', b]]),
      byFile: new Map([[a.filePath, a], [b.filePath, b]]),
      errors: [],
    };
    const idx = buildProjectIndex(project);
    const chains = idx.scopeChains('a:leaf');
    expect(chains.length).toBeGreaterThan(0);
    for (const c of chains) expect(new Set(c).size).toBe(c.length);
  });
});
