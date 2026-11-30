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
      errors: [],
    };
    const idx = buildProjectIndex(project);
    const chains = idx.scopeChains('a:leaf');
    expect(chains.length).toBeGreaterThan(0);
    for (const c of chains) expect(new Set(c).size).toBe(c.length);
  });
});
