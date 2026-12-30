import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildProjectIndex } from '@/core/overlay/projectIndex';
import { nodeReferences } from '@/core/overlay/references';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

async function indexOf(files: Record<string, Record<string, unknown>>) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`archcanvas/${p}`, y(d)])));
  return buildProjectIndex(await loadProject(fs));
}

describe('nodeReferences', () => {
  it('nodeReferences lists an enforcedBy naming the box and a cross-canvas edge to it', async () => {
    const idx = await indexOf({
      'main.yaml': {
        project: { name: 'T' },
        nodes: [
          { id: 'api', type: 'compute/service' },
          { id: 'svc', ref: 'svc.yaml' },
          {
            id: 'dmz',
            type: 'zone/network',
            contains: ['api'],
            enforcedBy: [{ kind: 'firewall', node: 'svc:orders-db' }, { kind: 'waf', node: 'svc:pg' }],
          },
        ],
        edges: [
          { from: { node: 'api' }, to: { node: '@svc/orders-db', port: 'query-in' } },
          { from: { node: 'api' }, to: { node: '@svc/pg' } },
        ],
      },
      'svc.yaml': {
        nodes: [
          { id: 'orders-db', type: 'data/database' },
          { id: 'pg', type: 'test-stack/server' },
          { id: 'worker', type: 'compute/service' },
        ],
        edges: [
          { from: { node: 'worker' }, to: { node: 'orders-db' } },
          { from: { node: 'worker' }, to: { node: 'pg' }, enforcedBy: [{ kind: 'gateway', node: 'svc:orders-db' }] },
        ],
      },
    });

    expect(nodeReferences(idx, 'svc:orders-db').sort()).toEqual([
      "arrow main:api → svc:orders-db (port 'query-in')",
      'enforcedBy (firewall) on main:dmz',
      'enforcedBy (gateway) on svc:worker → svc:pg',
    ]);
    expect(nodeReferences(idx, 'svc:worker')).toEqual([]);
  });
});
