import { describe, it, expect } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { loadProject, ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { serializeCanvas } from '@/storage/yamlCodec';
import { buildFrameModel, frameMemberIds, isFrameCandidate } from '@/core/frames/model';
import type { FrameModel, FrameZone } from '@/core/frames/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const y = (d: Record<string, unknown>) => serializeCanvas(d as any);

async function modelOf(files: Record<string, Record<string, unknown>>, canvasId = ROOT_CANVAS_KEY) {
  const fs = new InMemoryFileSystem();
  fs.seed(Object.fromEntries(Object.entries(files).map(([p, d]) => [`.archcanvas/${p}`, y(d)])));
  return buildFrameModel(await loadProject(fs), canvasId);
}
const svc = (id: string) => ({ id, type: 'compute/service' });
const zone = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'zone/namespace', ...extra });
const main = (nodes: unknown[], extra: Record<string, unknown> = {}) => ({ 'main.yaml': { project: { name: 'T' }, nodes, ...extra } });
const sub = (nodes: unknown[]) => ({ 'sub.yaml': { nodes } });
const ref = { id: 'sub', ref: 'sub.yaml' };
const TRUST = main(
  [
    zone('cluster', { contains: ['platform', 'tenant'] }),
    zone('platform', { trust: 'platform', contains: ['api'] }),
    zone('tenant', { trust: 'tenant', contains: ['inner'] }),
    zone('inner', { contains: ['db'] }),
    svc('api'),
    svc('db'),
  ],
  { trustLevels: ['tenant', 'platform'] },
);

describe('buildFrameModel', () => {
  it('zones and zone-namespace nodes are frames; ref nodes and other nodes are not', async () => {
    const m = await modelOf({
      ...main(
        [zone('edge', { displayName: 'Edge', contains: ['api'] }), { id: 'stripe', type: 'zone/vendor' }, svc('api'), svc('db'), { ...ref, trust: 'internal' }],
        { trustLevels: ['internal'] },
      ),
      ...sub([svc('w')]),
    });
    expect([...m.frames.keys()].sort()).toEqual(['edge', 'stripe']);
    expect(m.frames.get('edge')).toMatchObject({ displayName: 'Edge', type: 'zone/namespace', members: ['api'], depth: 0, setsTrust: false });
    expect(m.frames.get('stripe')).toMatchObject({ displayName: 'stripe', type: 'zone/vendor', members: [] });
  });

  it('members: same-canvas ids in contains order, once; unknown ids, other-canvas ids and the zone itself dropped', async () => {
    const m = await modelOf({
      ...main([zone('z', { contains: ['db', 'ghost', 'w', 'z', 'api', 'db'] }), svc('api'), svc('db'), ref]),
      ...sub([svc('w')]),
    });
    const z = m.frames.get('z')!;
    expect(z.members).toEqual(['db', 'api']);
    expect(m.memberOf.get('db')).toEqual(['z']);
    expect(z.parent).toBeUndefined();
  });

  it('nesting follows the zone tree; order is innermost first, ties in file order', async () => {
    const m = await modelOf(TRUST);
    expect(m.order).toEqual(['inner', 'platform', 'tenant', 'cluster']);
    expect(m.frames.get('inner')).toMatchObject({ parent: 'tenant', depth: 2 });
    expect(m.frames.get('platform')).toMatchObject({ parent: 'cluster', depth: 1 });
    expect(m.frames.get('cluster')!.members).toEqual(['platform', 'tenant']);
    expect(m.memberOf.get('inner')).toEqual(['tenant']);
  });

  it('trust: own level and tag; effectiveTrust from trustZoneOf; a trustless nested zone has no tag', async () => {
    const m = await modelOf(TRUST);
    expect(m.frames.get('platform')).toMatchObject({ setsTrust: true, trust: 'platform', effectiveTrust: 'platform' });
    expect(m.frames.get('inner')).toMatchObject({ setsTrust: false, effectiveTrust: 'tenant' });
    expect(m.frames.get('inner')!.trust).toBeUndefined();
    expect(m.frames.get('cluster')!.effectiveTrust).toBeUndefined();
  });

  it("a nested zone that sets its parent's level is still a boundary", async () => {
    const m = await modelOf(
      main([zone('outer', { trust: 'internal', contains: ['inner'] }), zone('inner', { trust: 'internal', contains: ['api'] }), svc('api')], {
        trustLevels: ['internal'],
      }),
    );
    expect(m.frames.get('inner')).toMatchObject({ parent: 'outer', setsTrust: true, trust: 'internal' });
  });

  it('a contains cycle terminates; both zones get a frame, nested as the tree breaks it', async () => {
    const m = await modelOf(main([zone('a', { contains: ['b', 'api'] }), zone('b', { contains: ['a'] }), svc('api')]));
    expect(m.order).toEqual(['a', 'b']);
    expect(m.frames.get('a')).toMatchObject({ parent: 'b', depth: 1, members: ['api'] });
    expect(m.frames.get('b')).toMatchObject({ depth: 0, members: ['a'] });
    expect(m.memberOf.has('b')).toBe(false);
    expect(m.conflicts.size).toBe(0);
  });

  it('a duplicate zone id: the first definition wins, the other draws no frame', async () => {
    const files = {
      ...main([zone('edge', { contains: ['api'] }), svc('api'), ref]),
      ...sub([zone('edge', { contains: ['w'] }), svc('w')]),
    };
    expect((await modelOf(files)).frames.get('edge')!.members).toEqual(['api']);
    const s = await modelOf(files, 'sub');
    expect(s.frames.has('edge')).toBe(false);
    expect(s.memberOf.has('w')).toBe(false);
  });

  it('conflicts: a node two sibling zones list sits in both (memberOf in file order); a zone two zones list is drawn in its tree parent', async () => {
    const m = await modelOf(
      main([zone('a', { contains: ['api', 'z'] }), zone('b', { contains: ['api', 'z'] }), zone('z', { contains: ['db'] }), svc('api'), svc('db')]),
    );
    expect([...m.conflicts].sort()).toEqual(['api', 'z']);
    expect(m.memberOf.get('api')).toEqual(['a', 'b']);
    expect(m.frames.get('a')!.members).toEqual(['api', 'z']);
    expect(m.frames.get('b')!.members).toEqual(['api']);
    expect(m.memberOf.get('z')).toEqual(['a']);
  });

  it('a node listed by a zone and a zone nested in it is no conflict', async () => {
    const m = await modelOf(main([zone('outer', { contains: ['inner', 'api'] }), zone('inner', { contains: ['api'] }), svc('api')]));
    expect(m.conflicts.size).toBe(0);
    expect(m.memberOf.get('api')).toEqual(['outer', 'inner']);
  });

  it('a zone-namespace node with no contains or trust nests where a zone lists it', async () => {
    const m = await modelOf(
      main([zone('cluster', { trust: 'internal', contains: ['stripe'] }), { id: 'stripe', type: 'zone/vendor' }], { trustLevels: ['internal'] }),
    );
    expect(m.frames.get('stripe')).toMatchObject({ parent: 'cluster', depth: 1, members: [], setsTrust: false, effectiveTrust: 'internal' });
  });

  it('frame depth counts this canvas only; effectiveTrust may come from another canvas; the subsystem label', async () => {
    const files = {
      ...main([zone('cluster', { displayName: 'Cluster', trust: 'internal', contains: ['sub'] }), ref], { trustLevels: ['internal'] }),
      ...sub([zone('inner', { contains: ['w'] }), svc('w')]),
    };
    const s = await modelOf(files, 'sub');
    expect(s.frames.get('inner')).toMatchObject({ depth: 0, effectiveTrust: 'internal' });
    expect(s.frames.get('inner')!.parent).toBeUndefined();
    expect(s.label).toEqual({ kind: 'in-zone', zoneName: 'Cluster', trust: 'internal' });
    expect((await modelOf(files)).label).toBeUndefined();
  });

  it('default: a trustless top-level zone is not drawn inside it; the root label names it', async () => {
    const m = await modelOf(
      main(
        [zone('operator', { displayName: 'Operator', trust: 'internal' }), { id: 'vendor', type: 'zone/vendor', contains: ['auth'] }, svc('auth'), svc('api')],
        { trustLevels: ['internal'], default: 'operator' },
      ),
    );
    expect(m.frames.get('vendor')).toMatchObject({ depth: 0, members: ['auth'], effectiveTrust: 'internal' });
    expect(m.frames.get('vendor')!.parent).toBeUndefined();
    expect(m.frames.get('operator')!.members).toEqual([]);
    expect(m.label).toEqual({ kind: 'outside-frames', zoneName: 'Operator', trust: 'internal' });
  });

  it('no outside-frames label when every root node is listed', async () => {
    const m = await modelOf(
      main([zone('operator', { trust: 'internal', contains: ['api'] }), svc('api')], { trustLevels: ['internal'], default: 'operator' }),
    );
    expect(m.label).toBeUndefined();
  });

  it('outside: on the root, the default zone even when every node is framed; none without a default', async () => {
    const framed = await modelOf(
      main(
        [
          zone('operator', { displayName: 'Operator', trust: 'internal' }),
          zone('edge', { displayName: 'Edge', trust: 'public', contains: ['web'] }),
          svc('web'),
        ],
        { trustLevels: ['public', 'internal'], default: 'operator' },
      ),
    );
    expect(framed.label).toBeUndefined();
    expect(framed.outside).toEqual({ zoneName: 'Operator', trust: 'internal' });

    const withLoose = await modelOf(
      main([zone('operator', { displayName: 'Operator', trust: 'internal' }), svc('loose')], { trustLevels: ['internal'], default: 'operator' }),
    );
    expect(withLoose.outside).toEqual({ zoneName: 'Operator', trust: 'internal' });
    expect(withLoose.label).toEqual({ kind: 'outside-frames', zoneName: 'Operator', trust: 'internal' });

    expect((await modelOf(TRUST)).outside).toBeUndefined();
  });

  it("outside: on a subsystem canvas, the ref node's zone, as the in-zone label names it", async () => {
    const files = {
      ...main([zone('cluster', { displayName: 'Cluster', trust: 'internal', contains: ['sub'] }), ref], { trustLevels: ['internal'] }),
      ...sub([zone('inner', { contains: ['w'] }), svc('w')]),
    };
    const s = await modelOf(files, 'sub');
    expect(s.outside).toEqual({ zoneName: 'Cluster', trust: 'internal' });
    expect(s.label).toEqual({ kind: 'in-zone', zoneName: 'Cluster', trust: 'internal' });

    const loose = await modelOf({ ...main([ref]), ...sub([zone('inner', { contains: ['w'] }), svc('w')]) }, 'sub');
    expect(loose.outside).toBeUndefined();
    expect(loose.label).toBeUndefined();
  });

  it('an unknown canvas id gives an empty model', async () => {
    const m = await modelOf(TRUST, 'nope');
    expect(m.frames.size).toBe(0);
    expect(m.order).toEqual([]);
  });
});

describe('isFrameCandidate', () => {
  it('a zone or a zone-namespace node, never a ref node', () => {
    expect(isFrameCandidate({ id: 'z', type: 'compute/service', contains: [] } as never)).toBe(true);
    expect(isFrameCandidate({ id: 'z', type: 'compute/service', trust: 'internal' } as never)).toBe(true);
    expect(isFrameCandidate({ id: 'v', type: 'zone/vendor' } as never)).toBe(true);
    expect(isFrameCandidate({ id: 'a', type: 'compute/service' } as never)).toBe(false);
    expect(isFrameCandidate({ id: 's', ref: 'sub.yaml', trust: 'internal' } as never)).toBe(false);
  });
});

describe('frameMemberIds', () => {
  it('lists every member at any depth, in pre-order and file order, without the zone itself', async () => {
    const m = await modelOf(TRUST);
    expect(frameMemberIds(m, 'cluster')).toEqual(['platform', 'api', 'tenant', 'inner', 'db']);
    expect(frameMemberIds(m, 'tenant')).toEqual(['inner', 'db']);
    expect(frameMemberIds(m, 'api')).toEqual([]);
  });

  it('stops at a cycle', () => {
    const zone = (id: string, members: string[]): FrameZone => ({ id, displayName: id, members, depth: 0, setsTrust: false });
    const cyclic: FrameModel = {
      frames: new Map([['a', zone('a', ['b'])], ['b', zone('b', ['a', 'x'])]]),
      order: ['a', 'b'],
      memberOf: new Map(),
      conflicts: new Set(),
    };
    expect(frameMemberIds(cyclic, 'a')).toEqual(['b', 'x']);
  });
});
