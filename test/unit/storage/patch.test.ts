import { describe, it, expect } from 'vitest';
import { applyPatch, baseProvenance, mergePatch, ownerAt } from '@/storage/patch';
import type { Canvas, PatchCanvas } from '@/types';

const CTX = { project: 'self', file: 'archcanvas/main.yaml' };

const node = (id: string, extra: object = {}) => ({ id, type: 'compute/service', ...extra });

function base(): Canvas {
  return {
    project: { name: 'base' },
    trustLevels: ['low', 'high'],
    nodes: [
      node('a', { displayName: 'A', args: { port: 80, tls: true }, codeRefs: ['a.ts'], unknownField: 'keep' }),
      node('b'),
      { id: 'sub', ref: 'sub.yaml' },
      node('zone', { contains: ['a', 'b'] }),
    ],
    edges: [
      { from: { node: 'a' }, to: { node: 'b' }, protocol: 'http' },
      { from: { node: 'b', port: 'out' }, to: { node: 'a', port: 'in' }, protocol: 'grpc' },
      { from: { node: 'sub' }, to: { node: 'a' }, protocol: 'http' },
      { from: { node: '@sub/inner' }, to: { node: 'b' }, protocol: 'http' },
    ],
    entities: [{ name: 'Order', description: 'o' }, { name: 'User' }],
  } as Canvas;
}

function run(patch: PatchCanvas, b: Canvas = base()) {
  return applyPatch(b, patch, baseProvenance(b, 'base'), CTX);
}

describe('mergePatch (RFC 7386)', () => {
  const cases: [string, unknown, unknown, unknown][] = [
    ['object merge', { a: 1 }, { b: 2 }, { a: 1, b: 2 }],
    ['scalar replace', { a: 1 }, { a: 2 }, { a: 2 }],
    ['null deletes', { a: 1, b: 2 }, { a: null }, { b: 2 }],
    ['null on missing key', { a: 1 }, { b: null }, { a: 1 }],
    ['array replaces', { a: [1, 2] }, { a: [3] }, { a: [3] }],
    ['nested merge', { a: { b: 1, c: 2 } }, { a: { b: 9 } }, { a: { b: 9, c: 2 } }],
    ['nested null', { a: { b: 1, c: 2 } }, { a: { b: null } }, { a: { c: 2 } }],
    ['object replaces scalar', { a: 'x' }, { a: { b: 1 } }, { a: { b: 1 } }],
    ['scalar replaces object', { a: { b: 1 } }, { a: 'x' }, { a: 'x' }],
    ['array replaces object', { a: { b: 1 } }, { a: [1] }, { a: [1] }],
    ['null inside new object dropped', { a: 1 }, { b: { c: null, d: 1 } }, { a: 1, b: { d: 1 } }],
    ['non-object patch replaces target', { a: 1 }, [1], [1]],
    ['scalar patch replaces target', { a: 1 }, 'x', 'x'],
    ['object patch over non-object target', 'x', { a: 1 }, { a: 1 }],
  ];
  it.each(cases)('%s', (_n, target, patch, expected) => {
    expect(mergePatch(target, patch)).toEqual(expected);
  });

  it('does not mutate its inputs', () => {
    const t = { a: { b: 1 } };
    mergePatch(t, { a: { b: 2 } });
    expect(t).toEqual({ a: { b: 1 } });
  });
});

describe('applyPatch nodes', () => {
  it('enrich merges fields and keeps unknown fields', () => {
    const r = run({ nodes: [{ id: 'a', args: { port: 81, tls: null as any }, description: 'd' }] });
    const a = r.canvas.nodes!.find((n) => n.id === 'a') as any;
    expect(a).toMatchObject({ type: 'compute/service', displayName: 'A', args: { port: 81 }, description: 'd', unknownField: 'keep' });
    expect(a.args.tls).toBeUndefined();
    expect(r.provenance.nodes.get('a')).toEqual({ origin: 'enriched', project: 'self' });
    expect(r.issues).toEqual([]);
  });

  it('same-type entry is an enrich', () => {
    const r = run({ nodes: [{ id: 'a', type: 'compute/service', description: 'x' }] });
    expect(r.provenance.nodes.get('a')).toEqual({ origin: 'enriched', project: 'self' });
  });

  it('replace swaps the type and records previousType', () => {
    const r = run({ nodes: [{ id: 'a', type: 'compute/worker', description: 'x' }] });
    const a = r.canvas.nodes!.find((n) => n.id === 'a') as any;
    expect(a.type).toBe('compute/worker');
    expect(a.displayName).toBe('A');
    expect(r.provenance.nodes.get('a')).toEqual({ origin: 'replaced', project: 'self', previousType: 'compute/service' });
  });

  it('remove cascades to edges, @id edges and contains', () => {
    const r = run({ nodes: [{ id: 'a', remove: true }, { id: 'sub', remove: true }] });
    const ids = r.canvas.nodes!.map((n) => n.id);
    expect(ids).toEqual(['b', 'zone']);
    expect(r.canvas.edges).toEqual([]);
    expect((r.canvas.nodes!.find((n) => n.id === 'zone') as any).contains).toEqual(['b']);
    expect(r.provenance.nodes.has('a')).toBe(false);
    expect(r.provenance.edges.size).toBe(0);
  });

  it('remove cascades to @id/... edges', () => {
    const b = base();
    b.nodes!.push({ id: 'ext', ref: 'ext.yaml' } as any);
    b.edges!.push({ from: { node: '@ext/x' }, to: { node: 'b' }, protocol: 'http' } as any);
    const r = run({ nodes: [{ id: 'ext', remove: true }] }, b);
    expect(r.canvas.edges!.some((e) => e.from.node.startsWith('@ext/'))).toBe(false);
    expect(r.canvas.edges).toHaveLength(4);
  });

  it('the remove key never reaches the output', () => {
    const r = run({ nodes: [{ id: 'n1', type: 'compute/service', add: true, remove: false }] });
    expect(JSON.stringify(r.canvas)).not.toContain('"remove"');
    expect(JSON.stringify(r.canvas)).not.toContain('"add"');
  });

  it('add: true sets origin added and is stripped from the merged node', () => {
    const r = run({ nodes: [{ id: 'n', type: 'data/database', add: true }] });
    expect(r.canvas.nodes!.find((n) => n.id === 'n')).toEqual({ id: 'n', type: 'data/database' });
    expect(r.canvas.nodes!.find((n) => n.id === 'n')).toBeTruthy();
    expect(r.provenance.nodes.get('n')).toEqual({ origin: 'added', project: 'self' });
  });

  it('unknown id without add is patch-target-missing, with a hint unless it removes', () => {
    const r = run({
      nodes: [{ id: 'ghost', description: 'x' }, { id: 'ghost2', remove: true }, { id: 'ghost3', type: 'compute/service' }],
    });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-target-missing', 'patch-target-missing', 'patch-target-missing']);
    expect(r.issues[0]).toMatchObject({ severity: 'error', file: CTX.file });
    expect(r.issues[0].message).toContain('ghost');
    expect(r.issues[0].message.endsWith('; to add it, set add: true')).toBe(true);
    expect(r.issues[1].message).not.toContain('add: true');
    expect(r.issues[2].message.endsWith('; to add it, set add: true')).toBe(true);
    expect(r.canvas.nodes!.some((n) => n.id === 'ghost3')).toBe(false);
    expect(r.canvas.nodes!.some((n) => n.id === 'ghost')).toBe(false);
  });

  it('add: true on an id the base has is patch-target-exists and not applied', () => {
    const r = run({ nodes: [{ id: 'a', type: 'compute/worker', add: true }] });
    expect(r.issues).toEqual([expect.objectContaining({ code: 'patch-target-exists', severity: 'error', file: CTX.file })]);
    expect((r.canvas.nodes!.find((n) => n.id === 'a') as any).type).toBe('compute/service');
    expect(r.provenance.nodes.get('a')).toEqual({ origin: 'base', project: 'base' });
  });

  it('add together with remove is file-invalid and ignored', () => {
    const r = run({ nodes: [{ id: 'a', add: true, remove: true }, { id: 'new', type: 'compute/service', add: true, remove: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['file-invalid', 'file-invalid']);
    expect(r.canvas.nodes!.some((n) => n.id === 'a')).toBe(true);
    expect(r.canvas.nodes!.some((n) => n.id === 'new')).toBe(false);
  });

  it('an added node without type or ref is file-invalid and ignored', () => {
    const r = run({ nodes: [{ id: 'bare', description: 'x', add: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['file-invalid']);
    expect(r.canvas.nodes!.some((n) => n.id === 'bare')).toBe(false);
  });

  it('an added node whose ref is null has no ref: file-invalid and ignored', () => {
    const r = run({ nodes: [{ id: 'bare', ref: null, add: true }] } as unknown as PatchCanvas);
    expect(r.issues.map((i) => i.code)).toEqual(['file-invalid']);
    expect(r.canvas.nodes!.some((n) => n.id === 'bare')).toBe(false);
  });

  it('a second add: true for the same id in one patch says the earlier entry may hold it', () => {
    const r = run({ nodes: [node('n', { add: true }), node('n', { add: true })] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-target-exists']);
    expect(r.issues[0].message).toContain('the base or an earlier entry in this patch already has that node');
  });

  it('an inherited add does not add a node', () => {
    const r = run({ nodes: [Object.assign(Object.create({ add: true }), node('n2'))] as any });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-target-missing']);
  });

  it('ref patch on a base ref node is recorded, not merged', () => {
    const r = run({ nodes: [{ id: 'sub', ref: 'sub-patch.yaml' }] });
    expect(r.patchRefs.get('sub')).toBe('sub-patch.yaml');
    expect((r.canvas.nodes!.find((n) => n.id === 'sub') as any).ref).toBe('sub.yaml');
    expect(r.provenance.nodes.get('sub')).toEqual({ origin: 'base', project: 'base' });
  });

  it('ref patch entry may also enrich other fields', () => {
    const r = run({ nodes: [{ id: 'sub', ref: 'sub-patch.yaml', trust: 'high' } as any] });
    expect((r.canvas.nodes!.find((n) => n.id === 'sub') as any)).toMatchObject({ ref: 'sub.yaml', trust: 'high' });
    expect(r.provenance.nodes.get('sub')?.origin).toBe('enriched');
  });

  it('added ref node is added as is and recorded', () => {
    const r = run({ nodes: [{ id: 'extra', ref: 'extra.yaml', add: true }] });
    expect(r.addedRefs.get('extra')).toBe('extra.yaml');
    expect(r.canvas.nodes!.find((n) => n.id === 'extra')).toEqual({ id: 'extra', ref: 'extra.yaml' });
    expect(r.provenance.nodes.get('extra')?.origin).toBe('added');
    expect(r.patchRefs.size).toBe(0);
  });
});

describe('applyPatch edges', () => {
  it('enrich with enforcedBy', () => {
    const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, enforcedBy: [{ kind: 'mtls' }] }] });
    expect(r.canvas.edges![0]).toMatchObject({ protocol: 'http', enforcedBy: [{ kind: 'mtls' }] });
    expect(r.provenance.edges.get('a→b')).toEqual({ origin: 'enriched', project: 'self' });
    expect(r.provenance.edgePathFields.get('a→b')).toBe('self');
  });

  it('ports match when the entry gives them, and are ignored when it does not', () => {
    const r = run({ edges: [{ from: { node: 'b', port: 'out' }, to: { node: 'a' }, label: 'L' }] });
    expect((r.canvas.edges![1] as any).label).toBe('L');
    expect(r.issues).toEqual([]);
    const r2 = run({ edges: [{ from: { node: 'b', port: 'zzz' }, to: { node: 'a' }, label: 'L' }] });
    expect(r2.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
  });

  it('an entry giving some ports matches the edge with exactly those ends before one that only agrees on them', () => {
    const b = {
      nodes: [node('a'), node('b')],
      edges: [
        { from: { node: 'a', port: 'p' }, to: { node: 'b', port: 'x' }, protocol: 'http' },
        { from: { node: 'a', port: 'p' }, to: { node: 'b' }, protocol: 'http' },
      ],
    } as unknown as Canvas;
    const r = run({ edges: [{ from: { node: 'a', port: 'p' }, to: { node: 'b' }, label: 'L' }] }, b);
    expect(r.issues).toEqual([]);
    expect((r.canvas.edges![1] as any).label).toBe('L');
    expect((r.canvas.edges![0] as any).label).toBeUndefined();
  });

  it('a stale enrichment of an edge the base removed is patch-edge-missing, never re-added', () => {
    const b = base();
    b.edges = b.edges!.filter((e) => !(e.from.node === 'a' && e.to.node === 'b'));
    const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, enforcedBy: [{ kind: 'mtls' }] }] }, b);
    expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
    expect(r.issues[0].message.endsWith('; to add it, set add: true')).toBe(true);
    expect(r.canvas.edges).toHaveLength(3);
  });

  describe('portless entries', () => {
    const mk = (...edges: object[]) => ({ nodes: [node('a'), node('b')], edges }) as unknown as Canvas;
    const e = (fp?: string, tp?: string) => ({
      from: { node: 'a', ...(fp ? { port: fp } : {}) },
      to: { node: 'b', ...(tp ? { port: tp } : {}) },
      protocol: 'http',
    });

    it('matches the portless edge when a ported edge also exists', () => {
      const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, label: 'L' }] }, mk(e('p1'), e()));
      expect(r.issues).toEqual([]);
      expect((r.canvas.edges![1] as any).label).toBe('L');
      expect((r.canvas.edges![0] as any).label).toBeUndefined();
    });

    it('matches the single ported edge', () => {
      const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, remove: true }] }, mk(e('p1')));
      expect(r.issues).toEqual([]);
      expect(r.canvas.edges).toEqual([]);
    });

    it('portless remove with two ported edges is ambiguous and applies nothing', () => {
      const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, remove: true }] }, mk(e('p1'), e('p2')));
      expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
      expect(r.issues[0].message).toContain('ambiguous');
      expect(r.canvas.edges).toHaveLength(2);
    });

    it('portless enrich with two ported edges is not applied', () => {
      const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, label: 'L' }] }, mk(e('p1'), e('p2')));
      expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
      expect(r.canvas.edges!.every((x: any) => x.label === undefined)).toBe(true);
    });
  });

  it('remove deletes the edge and its provenance', () => {
    const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, remove: true }] });
    expect(r.canvas.edges).toHaveLength(3);
    expect(r.provenance.edges.has('a→b')).toBe(false);
  });

  it('add: true adds an edge without a protocol, including @ref/node endpoints, and is stripped', () => {
    const r = run({ edges: [{ from: { node: 'a' }, to: { node: '@sub/x' }, add: true }] });
    expect(r.canvas.edges).toHaveLength(5);
    expect(r.canvas.edges![4]).toEqual({ from: { node: 'a' }, to: { node: '@sub/x' } });
    expect(r.provenance.edges.get('a→@sub/x')).toEqual({ origin: 'added', project: 'self' });
    expect(r.issues).toEqual([]);
  });

  it('add: true with the exact key of a base edge is patch-edge-exists and not applied', () => {
    const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, protocol: 'tcp', add: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-exists']);
    expect(r.canvas.edges).toHaveLength(4);
    expect((r.canvas.edges![0] as any).protocol).toBe('http');
  });

  it('add: true matches exactly: same nodes with different ports is a new edge', () => {
    const r = run({
      edges: [
        { from: { node: 'a', port: 'p' }, to: { node: 'b' }, add: true },
        { from: { node: 'b', port: 'out' }, to: { node: 'a' }, add: true },
      ],
    });
    expect(r.issues).toEqual([]);
    expect(r.canvas.edges).toHaveLength(6);
  });

  it('add: true on a repeated key within one patch is patch-edge-exists', () => {
    const e = { from: { node: 'a', port: 'p' }, to: { node: 'b' }, add: true };
    const r = run({ edges: [e, { ...e }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-exists']);
    expect(r.issues[0].message).toContain('the base or an earlier entry in this patch already has that edge');
  });

  it('add together with remove on an edge is file-invalid and ignored', () => {
    const r = run({ edges: [{ from: { node: 'a' }, to: { node: 'b' }, add: true, remove: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['file-invalid']);
    expect(r.canvas.edges).toHaveLength(4);
  });

  it('no match without add is patch-edge-missing, even with a protocol, and hints at add', () => {
    const r = run({ edges: [{ from: { node: 'x' }, to: { node: 'y' }, protocol: 'http' }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
    expect(r.issues[0].message.endsWith('; to add it, set add: true')).toBe(true);
    expect(r.canvas.edges).toHaveLength(4);
  });

  it('remove that matches nothing is patch-edge-missing without the hint', () => {
    const r = run({ edges: [{ from: { node: 'x' }, to: { node: 'y' }, remove: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
    expect(r.issues[0].message).not.toContain('add: true');
    expect(r.canvas.edges).toHaveLength(4);
  });
});

describe('applyPatch edges that name jobs', () => {
  it('a patch edge enriches the base edge with the same job only', () => {
    const b = {
      nodes: [node('svc'), node('pg')],
      edges: [
        { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } },
        { from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } },
      ],
    } as Canvas;
    const r = run({ edges: [{ from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' }, label: 'search' }] }, b);
    expect(r.issues).toEqual([]);
    expect((r.canvas.edges![0] as any).label).toBeUndefined();
    expect((r.canvas.edges![1] as any).label).toBe('search');
  });
});

describe('applyPatch entities and root', () => {
  it('entities enrich, add, remove', () => {
    const r = run({ entities: [{ name: 'Order', description: 'new' }, { name: 'Cart', add: true }, { name: 'User', remove: true }] });
    expect(r.issues).toEqual([]);
    expect(r.canvas.entities).toEqual([{ name: 'Order', description: 'new' }, { name: 'Cart' }]);
    expect(r.provenance.entities.get('Order')?.origin).toBe('enriched');
    expect(r.provenance.entities.get('Cart')?.origin).toBe('added');
    expect(r.provenance.entities.has('User')).toBe(false);
  });

  it('an entity without add that matches nothing is patch-target-missing, hint unless it removes', () => {
    const r = run({ entities: [{ name: 'Cart' }, { name: 'Ghost', remove: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-target-missing', 'patch-target-missing']);
    expect(r.issues[0].message.endsWith('; to add it, set add: true')).toBe(true);
    expect(r.issues[1].message).not.toContain('add: true');
    expect(r.canvas.entities!.map((e) => e.name)).toEqual(['Order', 'User']);
  });

  it('a second add: true for the same entity in one patch says the earlier entry may hold it', () => {
    const r = run({ entities: [{ name: 'Invoice', add: true }, { name: 'Invoice', add: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-target-exists']);
    expect(r.issues[0].message).toContain('the base or an earlier entry in this patch already has that entity');
  });

  it('an entity with add: true that the base has is patch-target-exists', () => {
    const r = run({ entities: [{ name: 'Order', description: 'x', add: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-target-exists']);
    expect(r.canvas.entities![0]).toEqual({ name: 'Order', description: 'o' });
  });

  it('add together with remove on an entity is file-invalid', () => {
    const r = run({ entities: [{ name: 'Order', add: true, remove: true }] });
    expect(r.issues.map((i) => i.code)).toEqual(['file-invalid']);
    expect(r.canvas.entities).toHaveLength(2);
  });

  it('add is stripped from an added entity', () => {
    const r = run({ entities: [{ name: 'Cart', add: true }] });
    expect(r.canvas.entities![2]).toEqual({ name: 'Cart' });
  });

  it('trustLevels replaces, extends is dropped, unknown root fields merge', () => {
    const b = base();
    (b as any).custom = { x: 1, y: 2 };
    const r = run({ extends: '../base', trustLevels: ['only'], custom: { y: null, z: 3 } } as any, b);
    expect(r.canvas.trustLevels).toEqual(['only']);
    expect((r.canvas as any).custom).toEqual({ x: 1, z: 3 });
    expect('extends' in r.canvas).toBe(false);
  });

  it('project metadata merges', () => {
    const r = run({ project: { name: 'mine' } });
    expect(r.canvas.project).toEqual({ name: 'mine' });
  });

  it('does not mutate base or base provenance', () => {
    const b = base();
    const snap = JSON.stringify(b);
    const prov = baseProvenance(b, 'base');
    applyPatch(b, { nodes: [{ id: 'a', remove: true }] }, prov, CTX);
    expect(JSON.stringify(b)).toBe(snap);
    expect(prov.nodes.has('a')).toBe(true);
  });
});

describe('rootPathFields', () => {
  it('base canvas codeRefs belong to the base; a patch takes them over; null drops them', () => {
    const b = { ...base(), codeRefs: ['x.ts'] } as Canvas;
    expect(baseProvenance(b, 'base').rootPathFields.get('codeRefs')).toBe('base');
    const none = applyPatch(b, { nodes: [] }, baseProvenance(b, 'base'), CTX);
    expect(none.provenance.rootPathFields.get('codeRefs')).toBe('base');
    const set = applyPatch(b, { codeRefs: ['y.ts'] } as PatchCanvas, baseProvenance(b, 'base'), CTX);
    expect(set.provenance.rootPathFields.get('codeRefs')).toBe('self');
    const del = applyPatch(b, { codeRefs: null } as unknown as PatchCanvas, baseProvenance(b, 'base'), CTX);
    expect(del.provenance.rootPathFields.has('codeRefs')).toBe(false);
  });
});

describe('provenance', () => {
  it('baseProvenance marks everything base', () => {
    const p = baseProvenance(base(), 'base');
    expect([...p.nodes.values()].every((t) => t.origin === 'base' && t.project === 'base')).toBe(true);
    expect(p.nodes.size).toBe(4);
    expect(p.edges.size).toBe(4);
    expect(p.entities.size).toBe(2);
  });

  it('records the project that last touched, over multiple patches', () => {
    const b = base();
    const p1 = applyPatch(b, { nodes: [{ id: 'a', description: 'x' }] }, baseProvenance(b, 'base'), { project: 'mid', file: 'f' });
    const p2 = applyPatch(p1.canvas, { nodes: [{ id: 'a', description: 'y' }] }, p1.provenance, { project: 'self', file: 'f' });
    expect(p2.provenance.nodes.get('a')).toEqual({ origin: 'enriched', project: 'self' });
    expect(p2.provenance.nodes.get('b')).toEqual({ origin: 'base', project: 'base' });
  });

  it('pathFields record the project that set codeRefs, decision, enforcedBy', () => {
    const r = run({ nodes: [
      { id: 'a', codeRefs: ['x.ts'], decision: 'docs/d.md' },
      { id: 'b', description: 'no path fields' },
      { id: 'n', type: 'data/database', add: true, enforcedBy: [{ kind: 'k' }] },
    ] });
    expect(r.provenance.pathFields.get('a')).toEqual(new Map([['codeRefs', 'self'], ['decision', 'self']]));
    expect(r.provenance.pathFields.has('b')).toBe(false);
    expect(r.provenance.pathFields.get('n')).toEqual(new Map([['enforcedBy', 'self']]));
  });

  it('removed nodes lose their pathFields', () => {
    const b = base();
    const prov = baseProvenance(b, 'base');
    prov.pathFields.set('a', new Map([['codeRefs', 'base']]));
    const r = applyPatch(b, { nodes: [{ id: 'a', remove: true }] }, prov, CTX);
    expect(r.provenance.pathFields.has('a')).toBe(false);
  });
});

describe('applyPatch: a patch cannot change what kind of node a base node is', () => {
  const unchanged = (r: ReturnType<typeof run>, id: string) => {
    expect(r.canvas.nodes!.find((n) => n.id === id)).toEqual(base().nodes!.find((n) => n.id === id));
    expect(r.provenance.nodes.get(id)).toEqual({ origin: 'base', project: 'base' });
    expect(r.patchRefs.size).toBe(0);
    expect(r.addedRefs.size).toBe(0);
  };

  it('type on a base ref node is file-invalid and the entry is not applied', () => {
    const r = run({ nodes: [{ id: 'sub', type: 'compute/worker', displayName: 'Sub' }] });
    expect(r.issues).toEqual([expect.objectContaining({ code: 'file-invalid', severity: 'error', file: CTX.file })]);
    expect(r.issues[0].message).toMatch(/'sub'.*ref node.*inline/);
    unchanged(r, 'sub');
  });

  it('ref on a base inline node is file-invalid and the entry is not applied', () => {
    const r = run({ nodes: [{ id: 'b', ref: 'b.yaml' }] });
    expect(r.issues).toEqual([expect.objectContaining({ code: 'file-invalid', severity: 'error', file: CTX.file })]);
    expect(r.issues[0].message).toMatch(/'b'.*inline node.*subsystem/);
    unchanged(r, 'b');
  });

  it('a null ref on a base ref node is file-invalid too', () => {
    const r = run({ nodes: [{ id: 'sub', ref: null } as any] });
    expect(r.issues.map((i) => i.code)).toEqual(['file-invalid']);
    unchanged(r, 'sub');
  });
});

describe('applyPatch reads only own keys', () => {
  /** An entry whose prototype carries `proto`: what a parsed __proto__ key would have produced. */
  const inheriting = <T extends object>(proto: object, own: T): T => Object.assign(Object.create(proto), own);

  it('an inherited remove neither removes a base node nor drops an added one', () => {
    const r = run({
      nodes: [inheriting({ remove: true }, { id: 'b', displayName: 'B' }), inheriting({ remove: true }, { ...node('n'), add: true })] as any,
    });
    expect(r.issues).toEqual([]);
    expect(r.canvas.nodes!.find((n) => n.id === 'b')).toMatchObject({ displayName: 'B' });
    expect(r.canvas.nodes!.some((n) => n.id === 'n')).toBe(true);
  });

  it('an inherited type is not a replacement, and an inherited ref is not a ref patch', () => {
    const r = run({
      nodes: [inheriting({ type: 'evil/type' }, { id: 'a', displayName: 'X' }), inheriting({ ref: 'x.yaml' }, { id: 'b', displayName: 'Y' })] as any,
    });
    expect(r.issues).toEqual([]);
    expect(r.provenance.nodes.get('a')?.origin).toBe('enriched');
    expect(r.patchRefs.size).toBe(0);
  });

  it('an inherited add does not make an unmatched edge an added one', () => {
    const r = run({ edges: [inheriting({ add: true }, { from: { node: 'a' }, to: { node: 'zone' } })] as any });
    expect(r.issues.map((i) => i.code)).toEqual(['patch-edge-missing']);
  });

  it('mergePatch never sets a prototype', () => {
    const merged = mergePatch({ a: 1 }, JSON.parse('{"__proto__": {"x": 1}, "b": 2}')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(merged.x).toBeUndefined();
    expect(merged).toEqual({ a: 1, b: 2 });
  });
});

describe('applyPatch { append }', () => {
  const note = (content: string) => ({ author: 'a', content });
  const appendBase = (): Canvas =>
    ({
      project: { name: 'base' },
      codeRefs: ['root.ts'],
      notes: [note('root')],
      nodes: [
        node('a', { codeRefs: ['a.ts'], notes: [note('n1')], enforcedBy: [{ kind: 'fw', decision: 'd.md' }] }),
        node('b'),
        node('z', { contains: ['a'], acceptsFrom: ['y'], trust: 'high' }),
        node('y', { contains: ['b'] }),
        { id: 'sub', ref: 'sub.yaml', contains: ['a'], acceptsFrom: ['y'], enforcedBy: [{ kind: 'fw' }] },
      ],
      edges: [{ from: { node: 'a' }, to: { node: 'b' }, notes: [note('e1')], entities: ['Order'], enforcedBy: [{ kind: 'mtls' }] }],
      entities: [{ name: 'Order', codeRefs: ['o.ts'] }],
    }) as Canvas;
  const apply = (patch: object, b: Canvas = appendBase(), prov = baseProvenance(b, 'base')) =>
    applyPatch(b, patch as PatchCanvas, prov, CTX);
  const nodeOf = (r: ReturnType<typeof apply>, id: string) => r.canvas.nodes!.find((n) => n.id === id) as any;

  it.each([
    ['codeRefs', ['a.ts'], 'b.ts'],
    ['notes', [note('n1')], note('n2')],
    ['enforcedBy', [{ kind: 'fw', decision: 'd.md' }], { kind: 'waf' }],
  ] as const)('an inline node entry appends to %s', (field, before, item) => {
    const r = apply({ nodes: [{ id: 'a', [field]: { append: [item] } }] });
    expect(r.issues).toEqual([]);
    expect(nodeOf(r, 'a')[field]).toEqual([...before, item]);
  });

  it.each([['contains'], ['acceptsFrom']] as const)('a zone entry appends to %s', (field) => {
    const r = apply({ nodes: [{ id: 'z', [field]: { append: ['b'] } }] });
    expect(nodeOf(r, 'z')[field]).toEqual([field === 'contains' ? 'a' : 'y', 'b']);
  });

  it('a ref node entry appends to contains, acceptsFrom and enforcedBy', () => {
    const r = apply({
      nodes: [{ id: 'sub', contains: { append: ['b'] }, acceptsFrom: { append: ['z'] }, enforcedBy: { append: [{ kind: 'waf' }] } }],
    });
    expect(nodeOf(r, 'sub')).toMatchObject({
      ref: 'sub.yaml',
      contains: ['a', 'b'],
      acceptsFrom: ['y', 'z'],
      enforcedBy: [{ kind: 'fw' }, { kind: 'waf' }],
    });
  });

  it('a typeless entry for a base ref node never leaves an { append } object in the view', () => {
    const r = apply({ nodes: [{ id: 'sub', codeRefs: { append: ['s.ts'] }, notes: { append: [note('s')] } }] });
    expect(nodeOf(r, 'sub')).toMatchObject({ ref: 'sub.yaml', codeRefs: ['s.ts'], notes: [note('s')] });
  });

  it('an edge entry appends to notes, entities and enforcedBy', () => {
    const r = apply({
      edges: [
        {
          from: { node: 'a' },
          to: { node: 'b' },
          notes: { append: [note('e2')] },
          entities: { append: ['User'] },
          enforcedBy: { append: [{ kind: 'vpn' }] },
        },
      ],
    });
    expect(r.canvas.edges![0]).toMatchObject({
      notes: [note('e1'), note('e2')],
      entities: ['Order', 'User'],
      enforcedBy: [{ kind: 'mtls' }, { kind: 'vpn' }],
    });
  });

  it('an entity entry appends to codeRefs', () => {
    const r = apply({ entities: [{ name: 'Order', codeRefs: { append: ['o2.ts'] } }] });
    expect(r.canvas.entities![0].codeRefs).toEqual(['o.ts', 'o2.ts']);
  });

  it('canvas-level codeRefs and notes append', () => {
    const r = apply({ codeRefs: { append: ['r2.ts'] }, notes: { append: [note('root2')] } });
    expect(r.canvas.codeRefs).toEqual(['root.ts', 'r2.ts']);
    expect(r.canvas.notes).toEqual([note('root'), note('root2')]);
  });

  it('a list the base lacks starts empty', () => {
    const r = apply({ nodes: [{ id: 'b', codeRefs: { append: ['b.ts'] } }] });
    expect(nodeOf(r, 'b').codeRefs).toEqual(['b.ts']);
  });

  it('a replace (different type) appends too', () => {
    const r = apply({ nodes: [{ id: 'a', type: 'compute/worker', codeRefs: { append: ['w.ts'] } }] });
    expect(nodeOf(r, 'a')).toMatchObject({ type: 'compute/worker', codeRefs: ['a.ts', 'w.ts'] });
  });

  it('equality is structural: key order does not matter, and duplicates within append collapse', () => {
    const r = apply({
      nodes: [
        {
          id: 'a',
          enforcedBy: { append: [{ decision: 'd.md', kind: 'fw' }, { kind: 'waf', description: 'w' }, { description: 'w', kind: 'waf' }] },
          codeRefs: { append: ['a.ts', 'c.ts', 'c.ts'] },
        },
      ],
    });
    expect(nodeOf(r, 'a').enforcedBy).toEqual([{ kind: 'fw', decision: 'd.md' }, { kind: 'waf', description: 'w' }]);
    expect(nodeOf(r, 'a').codeRefs).toEqual(['a.ts', 'c.ts']);
  });

  it('on an added node, edge or entity there is no base list: append is the items, deduplicated', () => {
    const r = apply({
      nodes: [{ id: 'n', type: 'compute/service', add: true, codeRefs: { append: ['n.ts', 'n.ts'] }, notes: { append: [note('x')] } }],
      edges: [{ from: { node: 'b' }, to: { node: 'a' }, add: true, entities: { append: ['Order', 'Order'] } }],
      entities: [{ name: 'Cart', add: true, codeRefs: { append: ['c.ts'] } }],
    });
    expect(r.issues).toEqual([]);
    expect(nodeOf(r, 'n')).toEqual({ id: 'n', type: 'compute/service', codeRefs: ['n.ts'], notes: [note('x')] });
    expect(r.canvas.edges![1].entities).toEqual(['Order']);
    expect(r.canvas.entities![1]).toEqual({ name: 'Cart', codeRefs: ['c.ts'] });
  });

  it('a bare list still replaces, and null still deletes', () => {
    const r = apply({ codeRefs: null, nodes: [{ id: 'a', codeRefs: ['only.ts'], notes: null }] });
    expect(nodeOf(r, 'a').codeRefs).toEqual(['only.ts']);
    expect('notes' in nodeOf(r, 'a')).toBe(false);
    expect('codeRefs' in r.canvas).toBe(false);
  });

  it('the removal cascade runs after append: a removed id appended to contains is dropped', () => {
    const r = apply({ nodes: [{ id: 'z', contains: { append: ['b'] } }, { id: 'b', remove: true }] });
    expect(nodeOf(r, 'z').contains).toEqual(['a']);
    const later = apply({ nodes: [{ id: 'b', remove: true }, { id: 'z', contains: { append: ['b'] } }] });
    expect(nodeOf(later, 'z').contains).toEqual(['a']);
  });

  it('a removed base zone leaves no acceptsFrom entry naming it', () => {
    const b = appendBase();
    const r = apply({ nodes: [{ id: 'y', remove: true }] }, b);
    expect(r.issues).toEqual([]);
    expect(nodeOf(r, 'z').acceptsFrom).toEqual([]);
    expect(nodeOf(r, 'sub').acceptsFrom).toEqual([]);
    expect(nodeOf(r, 'z').trust).toBe('high');
  });

  it('an appended acceptsFrom id naming a removed node is dropped', () => {
    const b = appendBase();
    const r = apply({ nodes: [{ id: 'b', remove: true }, { id: 'a', remove: true }, { id: 'sub', acceptsFrom: { append: ['b'] } }, { id: 'y', remove: true }] }, b);
    expect(nodeOf(r, 'sub').acceptsFrom).toEqual([]);
  });

  it('an id the patch removes and adds back keeps its references (acceptsFrom, contains)', () => {
    const b = appendBase();
    (b.nodes as any[]).push(node('in', { type: 'zone/group', trust: 'low', acceptsFrom: ['y'], contains: ['y'] }));
    const r = apply({ nodes: [{ id: 'y', remove: true }, { id: 'y', type: 'zone/group', trust: 'high', add: true }] }, b);
    expect(r.issues).toEqual([]);
    expect(nodeOf(r, 'in').acceptsFrom).toEqual(['y']);
    expect(nodeOf(r, 'in').contains).toEqual(['y']);
  });

  it('append on a field outside the list (an unknown field) merges as an object', () => {
    const r = apply({ nodes: [{ id: 'a', custom: { append: ['x'] } }] });
    expect(nodeOf(r, 'a').custom).toEqual({ append: ['x'] });
  });
});

describe('per-entry path owners', () => {
  it('ownerAt: a string owns every index; an array owns its own', () => {
    expect(ownerAt('core', 0)).toBe('core');
    expect(ownerAt('core', 7)).toBe('core');
    expect(ownerAt(['core', 'cloud'], 1)).toBe('cloud');
    expect(ownerAt(['core', 'cloud'], 2)).toBeUndefined();
    expect(ownerAt(undefined, 0)).toBeUndefined();
  });

  const b = (): Canvas =>
    ({
      codeRefs: ['root.ts'],
      nodes: [node('a', { codeRefs: ['a.ts'], decision: 'd.md', enforcedBy: [{ kind: 'fw' }] }), node('b')],
      edges: [{ from: { node: 'a' }, to: { node: 'b' }, enforcedBy: [{ kind: 'mtls' }] }],
      entities: [{ name: 'Order', codeRefs: ['o.ts'] }, { name: 'User' }],
    }) as Canvas;

  it('baseProvenance owns every path field the canvas writes, entities included', () => {
    const p = baseProvenance(b(), 'core');
    expect(p.pathFields.get('a')).toEqual(new Map([['codeRefs', 'core'], ['decision', 'core'], ['enforcedBy', 'core']]));
    expect(p.pathFields.has('b')).toBe(false);
    expect(p.edgePathFields.get('a→b')).toBe('core');
    expect(p.entityPathFields.get('Order')).toBe('core');
    expect(p.entityPathFields.has('User')).toBe(false);
    expect(p.rootPathFields.get('codeRefs')).toBe('core');
  });

  it('an appended job is owned by the patching project', () => {
    const base = { nodes: [{ id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'a' }] }] } as unknown as Canvas;
    const prov = baseProvenance(base, 'core');
    expect(prov.pathFields.get('pg')!.get('jobs')).toBe('core');
    const r = applyPatch(
      base,
      { nodes: [{ id: 'pg', jobs: { append: [{ type: 'data/database', name: 'b' }] } }] } as unknown as PatchCanvas,
      prov,
      { project: 'self', file: 'f' },
    );
    expect(r.issues).toEqual([]);
    expect(r.provenance.pathFields.get('pg')!.get('jobs')).toEqual(['core', 'self']);
  });

  it('after an append, base entries keep their owners and appended entries are the patch project', () => {
    const base = b();
    const r = applyPatch(
      base,
      {
        codeRefs: { append: ['r2.ts'] },
        nodes: [{ id: 'a', codeRefs: { append: ['a2.ts'] }, enforcedBy: { append: [{ kind: 'waf' }] } }],
        edges: [{ from: { node: 'a' }, to: { node: 'b' }, enforcedBy: { append: [{ kind: 'vpn' }] } }],
        entities: [{ name: 'Order', codeRefs: { append: ['o2.ts'] } }],
      } as unknown as PatchCanvas,
      baseProvenance(base, 'core'),
      { project: 'cloud', file: 'f' },
    );
    expect(r.issues).toEqual([]);
    const a = r.provenance.pathFields.get('a')!;
    expect(a.get('codeRefs')).toEqual(['core', 'cloud']);
    expect(a.get('enforcedBy')).toEqual(['core', 'cloud']);
    expect(a.get('decision')).toBe('core');
    expect(r.provenance.edgePathFields.get('a→b')).toEqual(['core', 'cloud']);
    expect(r.provenance.entityPathFields.get('Order')).toEqual(['core', 'cloud']);
    expect(r.provenance.rootPathFields.get('codeRefs')).toEqual(['core', 'cloud']);
  });

  it('a replaced list is owned wholly by the patch project; an append that adds nothing keeps the owner', () => {
    const base = b();
    const r = applyPatch(
      base,
      {
        nodes: [{ id: 'a', codeRefs: ['x.ts'], enforcedBy: { append: [{ kind: 'fw' }] } }],
        entities: [{ name: 'Order', codeRefs: ['p.ts'] }],
      } as unknown as PatchCanvas,
      baseProvenance(base, 'core'),
      { project: 'cloud', file: 'f' },
    );
    expect(r.provenance.pathFields.get('a')!.get('codeRefs')).toBe('cloud');
    expect(r.provenance.pathFields.get('a')!.get('enforcedBy')).toBe('core');
    expect(r.provenance.entityPathFields.get('Order')).toBe('cloud');
  });

  it('an append onto a list the base lacks is owned wholly by the patch project', () => {
    const base = b();
    const r = applyPatch(
      base,
      { nodes: [{ id: 'b', codeRefs: { append: ['b.ts'] } }], entities: [{ name: 'User', codeRefs: { append: ['u.ts'] } }] } as unknown as PatchCanvas,
      baseProvenance(base, 'core'),
      { project: 'cloud', file: 'f' },
    );
    expect(r.provenance.pathFields.get('b')!.get('codeRefs')).toBe('cloud');
    expect(r.provenance.entityPathFields.get('User')).toBe('cloud');
  });

  it('owners stay aligned through three projects', () => {
    const base = b();
    const mid = applyPatch(
      base,
      { nodes: [{ id: 'a', codeRefs: { append: ['mid.ts'] } }] } as unknown as PatchCanvas,
      baseProvenance(base, 'core'),
      { project: 'cloud', file: 'f' },
    );
    const top = applyPatch(
      mid.canvas,
      { nodes: [{ id: 'a', codeRefs: { append: ['a.ts', 'top.ts'] } }] } as unknown as PatchCanvas,
      mid.provenance,
      { project: 'self', file: 'f' },
    );
    expect((top.canvas.nodes![0] as any).codeRefs).toEqual(['a.ts', 'mid.ts', 'top.ts']);
    expect(top.provenance.pathFields.get('a')!.get('codeRefs')).toEqual(['core', 'cloud', 'self']);
  });

  it('null drops the owner; added and removed entities take and lose theirs', () => {
    const base = b();
    const r = applyPatch(
      base,
      {
        codeRefs: null,
        nodes: [{ id: 'a', codeRefs: null }],
        entities: [{ name: 'Order', remove: true }, { name: 'Cart', add: true, codeRefs: ['c.ts'] }],
      } as unknown as PatchCanvas,
      baseProvenance(base, 'core'),
      { project: 'cloud', file: 'f' },
    );
    expect(r.provenance.pathFields.get('a')!.has('codeRefs')).toBe(false);
    expect(r.provenance.rootPathFields.has('codeRefs')).toBe(false);
    expect(r.provenance.entityPathFields.has('Order')).toBe(false);
    expect(r.provenance.entityPathFields.get('Cart')).toBe('cloud');
  });
});

describe('{ append } on jobs', () => {
  it("{ append } on jobs adds to the base node's jobs; a plain list replaces them", () => {
    const base = { nodes: [{ id: 'pg', type: 'test-stack/server', jobs: [{ type: 'data/database', name: 'a' }] }] };
    const appended = applyPatch(base, { nodes: [{ id: 'pg', jobs: { append: [{ type: 'ai/vector-store', name: 'b' }] } }] }, baseProvenance(base, 'core'), CTX);
    expect((appended.canvas.nodes![0] as any).jobs!.map((j: any) => j.name)).toEqual(['a', 'b']);
    const replaced = applyPatch(base, { nodes: [{ id: 'pg', jobs: [{ type: 'ai/vector-store', name: 'b' }] }] }, baseProvenance(base, 'core'), CTX);
    expect((replaced.canvas.nodes![0] as any).jobs!.map((j: any) => j.name)).toEqual(['b']);
  });
});
