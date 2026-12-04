import { describe, it, expect } from 'vitest';
import type { Canvas } from '@/types';
import { composeCanvas, nodeOrigin, edgeOrigin, entityOrigin } from '@/core/graph/combined';
import { edgeKeyOf } from '@/types/edgeKey';

const c = (x: Record<string, unknown>) => x as unknown as Canvas;

const base = c({
  nodes: [
    { id: 'api', type: 'compute/service', displayName: 'API', position: { x: 1, y: 2 } },
    { id: 'db', type: 'data/database' },
  ],
  edges: [{ from: { node: 'api' }, to: { node: 'db' }, protocol: 'sql' }],
  entities: [{ name: 'User' }],
});

const own = (data: Record<string, unknown>, isPatch = true) => ({ data: c(data), filePath: '.archcanvas/main.yaml', isPatch });

describe('composeCanvas', () => {
  it('a patch enriching a base node yields changed and the merged field', () => {
    const r = composeCanvas({
      canvasId: '__root__', baseName: 'core', base,
      own: own({ nodes: [{ id: 'api', displayName: 'Gateway' }] }),
    })!;
    expect(r.canvas.nodes?.find((n) => n.id === 'api')).toMatchObject({ type: 'compute/service', displayName: 'Gateway' });
    expect(nodeOrigin(r, 'api')).toBe('changed');
    expect(nodeOrigin(r, 'db')).toBe('base');
    expect(r.diff.nodes.get('api')?.status).toBe('modified');
  });

  it('an add: true node yields added', () => {
    const r = composeCanvas({
      canvasId: '__root__', baseName: 'core', base,
      own: own({ nodes: [{ id: 'cache', type: 'data/cache', add: true }] }),
    })!;
    expect(nodeOrigin(r, 'cache')).toBe('added');
    expect(r.diff.nodes.get('cache')?.status).toBe('added');
  });

  it('remove: true yields a removed diff entry and no node', () => {
    const r = composeCanvas({
      canvasId: '__root__', baseName: 'core', base,
      own: own({ nodes: [{ id: 'db', remove: true }] }),
    })!;
    expect(r.canvas.nodes?.some((n) => n.id === 'db')).toBe(false);
    expect(r.diff.nodes.get('db')?.status).toBe('removed');
    expect(r.diff.edges.size).toBe(1);
    expect([...r.diff.edges.values()][0].status).toBe('removed');
  });

  it('an unpatched base canvas is the base with every origin base', () => {
    const r = composeCanvas({ canvasId: 'x', baseName: 'core', base })!;
    expect(r.canvas).toBe(base);
    expect(nodeOrigin(r, 'api')).toBe('base');
    expect(edgeOrigin(r, edgeKeyOf('api', undefined, 'db', undefined))).toBe('base');
    expect(entityOrigin(r, 'User')).toBe('base');
    expect(r.diff.summary.nodesAdded + r.diff.summary.nodesModified + r.diff.summary.nodesRemoved).toBe(0);
  });

  it('an added subsystem is its own data, all added', () => {
    const data = c({ nodes: [{ id: 'w', type: 'compute/worker' }], edges: [], entities: [{ name: 'E' }] });
    const r = composeCanvas({ canvasId: 'sub', baseName: 'core', own: own(data as never, false) })!;
    expect(r.canvas).toBe(data);
    expect(nodeOrigin(r, 'w')).toBe('added');
    expect(entityOrigin(r, 'E')).toBe('added');
  });

  it('a chain node added by a middle project counts as base', () => {
    // The base passed in is already the middle project's combined canvas.
    const middle = c({ nodes: [{ id: 'mid-added', type: 'compute/service' }] });
    const r = composeCanvas({ canvasId: '__root__', baseName: 'cloud', base: middle, own: own({}) })!;
    expect(nodeOrigin(r, 'mid-added')).toBe('base');
  });

  it('a patch position on a base node is honoured in the combined canvas', () => {
    const r = composeCanvas({
      canvasId: '__root__', baseName: 'core', base,
      own: own({ nodes: [{ id: 'api', position: { x: 50, y: 60 } }] }),
    })!;
    expect(r.canvas.nodes?.find((n) => n.id === 'api')?.position).toEqual({ x: 50, y: 60 });
  });

  it('issues from applyPatch are returned', () => {
    const r = composeCanvas({
      canvasId: '__root__', baseName: 'core', base,
      own: own({ nodes: [{ id: 'nope', displayName: 'X' }] }),
    })!;
    expect(r.issues.map((i) => i.code)).toContain('patch-target-missing');
  });

  it('is undefined with neither file', () => {
    expect(composeCanvas({ canvasId: 'x', baseName: 'core' })).toBeUndefined();
  });
});

describe('an added subsystem with the id of a base canvas', () => {
  it('is diffed against nothing, so no base node shows as removed', () => {
    const base = { nodes: [{ id: 'leaf', type: 'data/cache' }] } as unknown as Canvas;
    const own = { nodes: [{ id: 'mine', type: 'compute/service' }] } as unknown as Canvas;
    const c = composeCanvas({ canvasId: 'inner', baseName: 'core', base, own: { data: own, filePath: '.archcanvas/inner.yaml', isPatch: false, referenced: true } })!;
    expect(c.canvas).toBe(own);
    expect([...c.diff.nodes].filter(([, d]) => d.status === 'removed')).toEqual([]);
    expect(c.diff.nodes.get('mine')?.status).toBe('added');
  });
});

