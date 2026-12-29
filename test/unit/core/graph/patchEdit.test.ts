import { describe, it, expect } from 'vitest';
import { enablePatches, applyPatches } from 'immer';
import type { Canvas, Edge } from '@/types';
import { PatchCanvas } from '@/types';
import type { EngineResult } from '@/core/graph/types';
import type { NodeDefRegistry } from '@/core/registry/core';
import { composeCanvas } from '@/core/graph/combined';
import {
  keepsEntry,
  patchAddEdge,
  patchCheckNewEntity,
  patchCheckNewId,
  patchJobEdit,
  patchRemoveEdge,
  patchRemoveEntity,
  patchRemoveNode,
  patchUpdateEdge,
  patchUpdateEntity,
  patchUpdateNode,
  type PatchCtx,
} from '@/core/graph/patchEdit';
import { registryWith, serviceNodeDef } from '../../../core/graph/helpers';
import { stackRegistry } from '../../../helpers/stackTypes';

enablePatches();

const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const ROOT = '__root__';

const N1 = { author: 'a', content: 'one' };
const N2 = { author: 'a', content: 'two' };
const N3 = { author: 'a', content: 'three' };

const base = c({
  nodes: [
    {
      id: 'api',
      type: 'compute/service',
      displayName: 'API',
      args: { runtime: 'node', replicas: 2 },
      notes: [N1],
      codeRefs: ['src/api'],
    },
    { id: 'db', type: 'data/database' },
    { id: 'svc', ref: 'svc.yaml' },
  ],
  edges: [
    { from: { node: 'api', port: 'http-out' }, to: { node: 'db', port: 'sql-in' }, protocol: 'sql' },
    { from: { node: 'db' }, to: { node: 'api' }, entities: ['User'] },
  ],
  entities: [{ name: 'User', description: 'a user', codeRefs: ['src/user.ts'] }, { name: 'Order' }],
});

function ctx(patch: Record<string, unknown>, registry?: NodeDefRegistry): PatchCtx {
  const p = c(patch);
  const combined = composeCanvas({
    canvasId: ROOT,
    baseName: 'core',
    base,
    own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true },
  })!;
  return { patch: p, base, combined, registry };
}

/** Every patch a test produces must load again as a patch file. */
function valid(patch: Canvas): Canvas {
  const parsed = PatchCanvas.safeParse(patch);
  expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
  return patch;
}

function data(r: EngineResult): Canvas {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
  return valid(r.data);
}

/** The canvas the written patch shows: base with the new patch applied. */
const shown = (patch: Canvas) => ctx(patch as unknown as Record<string, unknown>).combined.canvas;
const node = (canvas: Canvas, id: string) => (canvas.nodes ?? []).find((n) => n.id === id) as Record<string, unknown> | undefined;
const entity = (canvas: Canvas, name: string) => (canvas.entities ?? []).find((e) => e.name === name);

describe('patchUpdateNode on a base node', () => {
  it('updateNode on a base node creates { id, field }', () => {
    const out = data(patchUpdateNode(ctx({}), 'db', { displayName: 'Primary' }));
    expect(out.nodes).toEqual([{ id: 'db', displayName: 'Primary' }]);
    expect(node(shown(out), 'db')).toMatchObject({ type: 'data/database', displayName: 'Primary' });
  });

  it('setting a field back to the base value removes it', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', displayName: 'Gateway', description: 'd' }] }), 'api', { displayName: 'API' }));
    expect(out.nodes).toEqual([{ id: 'api', description: 'd' }]);
  });

  it('an entry reduced to { id } is deleted', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', displayName: 'Gateway' }, { id: 'db', description: 'x' }] }), 'api', { displayName: 'API' }));
    expect(out.nodes).toEqual([{ id: 'db', description: 'x' }]);
  });

  it('an entry with ref keeps ref when reduced', () => {
    // updateNode refuses a ref node (as the engine does today), so the entry is untouched...
    const withRef = ctx({ nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }] });
    const r = patchUpdateNode(withRef, 'svc', { notes: [N1] } as never);
    expect(r).toEqual({ ok: false, error: { code: 'INVALID_REF_NODE_UPDATE' } });
    // ...and the rule that decides whether an entry stays keeps a ref.
    expect(keepsEntry({ id: 'svc', ref: 'svc-patch.yaml' }, ['id'])).toBe(true);
    expect(keepsEntry({ id: 'svc' }, ['id'])).toBe(false);
    expect(keepsEntry({ from: { node: 'a' }, to: { node: 'b' } }, ['from', 'to'])).toBe(false);
    expect(keepsEntry({ name: 'User', 'x-owner': 'me' }, ['name'])).toBe(true);
  });

  it('removing a field the base has writes null; removing one only the entry has drops it', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', description: 'mine' }] }), 'api', { displayName: undefined, description: undefined }));
    expect(out.nodes).toEqual([{ id: 'api', displayName: null }]);
    expect(node(shown(out), 'api')).not.toHaveProperty('displayName');
  });

  it('args: a changed key is set, an unchanged key is absent, an added key is set', () => {
    const out = data(patchUpdateNode(ctx({}), 'api', { args: { runtime: 'go', replicas: 2, description: 'x' } }));
    expect(out.nodes).toEqual([{ id: 'api', args: { runtime: 'go', description: 'x' } }]);
    expect(node(shown(out), 'api')?.args).toEqual({ runtime: 'go', replicas: 2, description: 'x' });
  });

  it('args: an arg set back to the base value leaves the entry, and other entry args stay', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', args: { runtime: 'go', description: 'x' } }] }), 'api', {
      args: { runtime: 'node', replicas: 2, description: 'x' },
    }));
    expect(out.nodes).toEqual([{ id: 'api', args: { description: 'x' } }]);
  });

  it('args written into an existing entry share no object with the base canvas', () => {
    const zones = ['eu', 'us'];
    const b = c({ nodes: [{ id: 'api', type: 'compute/service', args: { runtime: 'node', zones } }] });
    const p = c({ nodes: [{ id: 'api', args: { runtime: 'go' } }] });
    const combined = composeCanvas({ canvasId: ROOT, baseName: 'core', base: b, own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true } })!;
    const out = data(patchUpdateNode({ patch: p, base: b, combined }, 'api', { args: { runtime: 'go', zones, mirror: zones } as never }));
    const written = (out.nodes![0] as unknown as { args: { mirror: string[] } }).args.mirror;
    expect(written).toEqual(['eu', 'us']);
    // Its own copy: a later change to the patch's value can't reach the base canvas.
    expect(written).not.toBe(zones);
  });

  it('args: removing every arg writes args: null', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', args: { runtime: 'go' } }] }), 'api', { args: {} }));
    expect(out.nodes).toEqual([{ id: 'api', args: null }]);
    expect(node(shown(out), 'api')).not.toHaveProperty('args');
  });

  it('args: removing one base key while others stay is refused, since a patch file cannot write null inside args', () => {
    const c0 = ctx({ nodes: [{ id: 'api', args: { runtime: 'go' } }] });
    const r = patchUpdateNode(c0, 'api', { args: { runtime: 'go' } });
    expect(r).toEqual({ ok: false, error: { code: 'BASE_ARG_REMOVAL', nodeId: 'api', arg: 'replicas' } });
  });

  it('notes: a base list plus one gives { append: [one] } when the entry has none', () => {
    const out = data(patchUpdateNode(ctx({}), 'api', { notes: [N1, N2] }));
    expect(out.nodes).toEqual([{ id: 'api', notes: { append: [N2] } }]);
    expect(node(shown(out), 'api')?.notes).toEqual([N1, N2]);
  });

  it('notes: an existing bare list stays bare', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', notes: [N1, N2] }] }), 'api', { notes: [N1, N2, N3] }));
    expect(out.nodes).toEqual([{ id: 'api', notes: [N1, N2, N3] }]);
  });

  it('notes: an existing { append } stays append while the prefix holds, and becomes bare when a base item is removed', () => {
    const c0 = ctx({ nodes: [{ id: 'api', notes: { append: [N2] } }] });
    const kept = data(patchUpdateNode(c0, 'api', { notes: [N1, N2, N3] }));
    expect(kept.nodes).toEqual([{ id: 'api', notes: { append: [N2, N3] } }]);

    const bare = data(patchUpdateNode(c0, 'api', { notes: [N2, N3] }));
    expect(bare.nodes).toEqual([{ id: 'api', notes: [N2, N3] }]);
    expect(node(shown(bare), 'api')?.notes).toEqual([N2, N3]);
  });

  it('notes: a list an append cannot express (a repeated base item) is written bare', () => {
    const out = data(patchUpdateNode(ctx({}), 'api', { notes: [N1, N1] }));
    expect(out.nodes).toEqual([{ id: 'api', notes: [N1, N1] }]);
  });

  it('a list back to the base list removes the field; an empty list equals none', () => {
    const back = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', notes: { append: [N2] }, description: 'd' }] }), 'api', { notes: [N1] }));
    expect(back.nodes).toEqual([{ id: 'api', description: 'd' }]);
    const empty = data(patchUpdateNode(ctx({}), 'db', { codeRefs: [] }));
    expect(empty.nodes ?? []).toEqual([]);
  });

  it('an { append } update is read against the base list', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'api', codeRefs: { append: ['src/a'] } }] }), 'api', {
      codeRefs: { append: ['src/a', 'src/b'] },
    }));
    expect(out.nodes).toEqual([{ id: 'api', codeRefs: { append: ['src/a', 'src/b'] } }]);
    expect(node(shown(out), 'api')?.codeRefs).toEqual(['src/api', 'src/a', 'src/b']);
  });

  it('unknown fields and untouched fields on the entry survive', () => {
    const before = c({
      nodes: [
        { id: 'db', description: 'other' },
        { id: 'api', description: 'd', 'x-team': { owner: 'core' }, codeRefs: { append: ['src/x'] }, args: { runtime: 'go' } },
      ],
    });
    const out = data(patchUpdateNode(ctx(before as never), 'api', { displayName: 'Gateway' }));
    const prev = before.nodes![1] as Record<string, unknown>;
    const next = out.nodes![1] as Record<string, unknown>;
    expect(next).toEqual({ ...prev, displayName: 'Gateway' });
    expect(next['x-team']).toBe(prev['x-team']);
    expect(next.codeRefs).toBe(prev.codeRefs);
    expect(next.args).toBe(prev.args);
    expect(out.nodes![0]).toBe(before.nodes![0]);
  });

  it('an edit that changes nothing writes nothing', () => {
    const r = patchUpdateNode(ctx({ nodes: [{ id: 'api', displayName: 'Gateway' }] }), 'api', { displayName: 'Gateway' });
    expect(r.ok && r.patches).toEqual([]);
  });

  it('the engine validates the combined node: invalid args warn against its type, as today', () => {
    // The patch entry has no type; the warning can only come from the combined node.
    const registry = registryWith(['compute/service', serviceNodeDef]);
    const r = patchUpdateNode(ctx({}, registry), 'api', { args: { runtime: 'python', replicas: 2 } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.warnings).toContainEqual(expect.objectContaining({ code: 'INVALID_ARG', nodeId: 'api', arg: 'runtime' }));
  });

  it('an op the engine refuses on the combined canvas fails with its error and the patch is unchanged', () => {
    const c0 = ctx({ nodes: [{ id: 'db', remove: true }] });
    expect(patchUpdateNode(c0, 'db', { displayName: 'x' })).toEqual({ ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: 'db' } });
    expect(patchUpdateNode(c0, 'nope', { displayName: 'x' })).toEqual({ ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: 'nope' } });
    expect(c0.patch).toEqual({ nodes: [{ id: 'db', remove: true }] });
  });

  it('a base node never gets a position written', () => {
    const r = patchUpdateNode(ctx({}), 'api', { position: { x: 1, y: 2 } });
    expect(r).toEqual({ ok: false, error: { code: 'BASE_NODE_POSITION', nodeId: 'api' } });
  });

  it('undo of the result restores the patch exactly', () => {
    const before = c({ nodes: [{ id: 'api', notes: { append: [N2] }, 'x-k': 1 }] });
    const r = patchUpdateNode(ctx(before as never), 'api', { notes: [N3], displayName: 'G' });
    if (!r.ok) throw new Error();
    valid(r.data);
    expect(applyPatches(r.data, r.inversePatches)).toEqual(before);

    const created = patchUpdateNode(ctx({}), 'db', { description: 'x' });
    if (!created.ok) throw new Error();
    expect(valid(created.data)).toEqual({ nodes: [{ id: 'db', description: 'x' }] });
    expect(applyPatches(created.data, created.inversePatches)).toEqual({});
  });
});

describe('patchUpdateNode on an added node', () => {
  it('writes the entry directly, as today', () => {
    const out = data(patchUpdateNode(ctx({ nodes: [{ id: 'cache', type: 'data/cache', add: true }] }), 'cache', { displayName: 'Cache' }));
    expect(out.nodes).toEqual([{ id: 'cache', type: 'data/cache', add: true, displayName: 'Cache' }]);
  });

  // An agent may remove a base node and add its own under the same id.
  const reused = { nodes: [{ id: 'db', remove: true }, { id: 'db', type: 'data/cache', add: true }] };

  it('an added node that reuses a removed base id: updateNode edits its add entry, not the removal', () => {
    const out = data(patchUpdateNode(ctx(reused), 'db', { displayName: 'Cache' }));
    expect(out.nodes).toEqual([{ id: 'db', remove: true }, { id: 'db', type: 'data/cache', add: true, displayName: 'Cache' }]);
    expect(node(shown(out), 'db')).toMatchObject({ type: 'data/cache', displayName: 'Cache' });
  });

  it('an added node that reuses a removed base id: removeNode deletes its add entry and keeps the removal', () => {
    const out = data(patchRemoveNode(ctx(reused), 'db'));
    expect(out.nodes).toEqual([{ id: 'db', remove: true }]);
    expect(node(shown(out), 'db')).toBeUndefined();
  });
});

describe('patchUpdateNode: contains on a base zone', () => {
  const zoneBase = c({ nodes: [
    { id: 'dmz', type: 'zone/network', trust: 'dmz', contains: ['web'] },
    { id: 'ops', type: 'zone/vendor' },
    { id: 'web', type: 'compute/service' },
  ] });
  const zctx = (patch: Record<string, unknown>): PatchCtx => {
    const p = c(patch);
    const combined = composeCanvas({
      canvasId: ROOT,
      baseName: 'core',
      base: zoneBase,
      own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true },
    })!;
    return { patch: p, base: zoneBase, combined };
  };
  const zshown = (patch: Canvas) => zctx(patch as unknown as Record<string, unknown>).combined.canvas;
  const API = { id: 'api', type: 'compute/service', add: true };
  const WORKER = { id: 'worker', type: 'compute/service', add: true };
  const replace = { ok: false, error: { code: 'BASE_CONTAINS_REPLACE', nodeId: 'dmz' } };

  it('adding an own node writes { append: [id] }, also on a base zone with no list', () => {
    const out = data(patchUpdateNode(zctx({ nodes: [API] }), 'dmz', { contains: ['web', 'api'] }));
    expect(out.nodes).toEqual([API, { id: 'dmz', contains: { append: ['api'] } }]);
    expect(node(zshown(out), 'dmz')?.contains).toEqual(['web', 'api']);
    expect(data(patchUpdateNode(zctx({ nodes: [API] }), 'ops', { contains: ['api'] })).nodes![1]).toEqual({ id: 'ops', contains: { append: ['api'] } });
  });
  it('an existing append list is extended', () => {
    const c0 = zctx({ nodes: [{ id: 'dmz', contains: { append: ['api'] } }, API, WORKER] });
    expect(data(patchUpdateNode(c0, 'dmz', { contains: ['web', 'api', 'worker'] })).nodes![0]).toEqual({ id: 'dmz', contains: { append: ['api', 'worker'] } });
  });
  it('removing an appended member edits the list; the last one drops the key, then the bare entry', () => {
    const two = zctx({ nodes: [{ id: 'dmz', description: 'edge', contains: { append: ['api', 'worker'] } }, API, WORKER] });
    expect(data(patchUpdateNode(two, 'dmz', { contains: ['web', 'worker'] })).nodes![0]).toEqual({ id: 'dmz', description: 'edge', contains: { append: ['worker'] } });
    expect(data(patchUpdateNode(zctx({ nodes: [{ id: 'dmz', contains: { append: ['api'] } }, API] }), 'dmz', { contains: ['web'] })).nodes).toEqual([API]);
  });
  it("removing or deleting what the base lists is refused: a base zone's list is never replaced", () => {
    const c0 = zctx({ nodes: [{ id: 'dmz', contains: { append: ['api'] } }, API] });
    expect(patchUpdateNode(c0, 'dmz', { contains: ['api'] })).toEqual(replace);
    expect(patchUpdateNode(c0, 'dmz', { contains: undefined })).toEqual(replace);
  });
  it('an entry that already replaces the list stays editable', () => {
    const c0 = zctx({ nodes: [{ id: 'dmz', contains: ['api'] }, API, WORKER] });
    expect(data(patchUpdateNode(c0, 'dmz', { contains: ['api', 'worker'] })).nodes![0]).toEqual({ id: 'dmz', contains: ['api', 'worker'] });
  });
});

describe('patchRemoveNode', () => {
  it('removeNode on a base node writes exactly { id, remove: true } and drops edge entries touching it', () => {
    const before = {
      nodes: [{ id: 'db', description: 'x', 'x-k': 1 }, { id: 'cache', type: 'data/cache', add: true }],
      edges: [
        { from: { node: 'api' }, to: { node: 'db' }, label: 'reads' },
        { from: { node: 'cache' }, to: { node: 'db' }, add: true },
        { from: { node: 'db' }, to: { node: '@svc/inner' }, add: true },
        { from: { node: 'api' }, to: { node: 'cache' }, add: true },
      ],
    };
    const out = data(patchRemoveNode(ctx(before), 'db'));
    expect(out.nodes).toEqual([{ id: 'db', remove: true }, { id: 'cache', type: 'data/cache', add: true }]);
    expect(out.edges).toEqual([{ from: { node: 'api' }, to: { node: 'cache' }, add: true }]);
    expect(shown(out).nodes!.map((n) => n.id)).toEqual(['api', 'svc', 'cache']);
    expect(shown(out).edges).toEqual([{ from: { node: 'api' }, to: { node: 'cache' } }]);
  });

  it('a base ref node loses its ref and cross-scope edge entries through it', () => {
    const out = data(patchRemoveNode(ctx({
      nodes: [{ id: 'svc', ref: 'svc-patch.yaml' }],
      edges: [{ from: { node: 'api' }, to: { node: '@svc/inner' }, add: true }],
    }), 'svc'));
    expect(out.nodes).toEqual([{ id: 'svc', remove: true }]);
    expect(out.edges).toEqual([]);
  });

  it('a base node without an entry gets one appended', () => {
    const out = data(patchRemoveNode(ctx({ nodes: [{ id: 'api', description: 'd' }] }), 'db'));
    expect(out.nodes).toEqual([{ id: 'api', description: 'd' }, { id: 'db', remove: true }]);
  });

  it('removeNode on an added node deletes the entry', () => {
    const out = data(patchRemoveNode(ctx({
      nodes: [{ id: 'cache', type: 'data/cache', add: true }],
      edges: [{ from: { node: 'api' }, to: { node: 'cache' }, add: true }],
    }), 'cache'));
    expect(out.nodes).toEqual([]);
    expect(out.edges).toEqual([]);
  });

  it('a node the combined canvas does not hold is NODE_NOT_FOUND', () => {
    expect(patchRemoveNode(ctx({}), 'nope')).toEqual({ ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: 'nope' } });
  });

  it('undo restores the entry and every dropped edge entry', () => {
    const before = c({
      nodes: [{ id: 'db', description: 'x' }],
      edges: [{ from: { node: 'api' }, to: { node: 'db' }, label: 'l' }, { from: { node: 'db' }, to: { node: 'api' }, label: 'm' }],
    });
    const r = patchRemoveNode(ctx(before as never), 'db');
    if (!r.ok) throw new Error();
    valid(r.data);
    expect(applyPatches(r.data, r.inversePatches)).toEqual(before);
  });
});

describe('patch edges', () => {
  const apiDb = { from: { node: 'api', port: 'http-out' }, to: { node: 'db', port: 'sql-in' } };

  it('updateEdge on a base edge with ports writes an entry with the same ports', () => {
    const out = data(patchUpdateEdge(ctx({}), apiDb, { label: 'reads' }));
    expect(out.edges).toEqual([{ ...apiDb, label: 'reads' }]);
    expect(shown(out).edges![0]).toMatchObject({ protocol: 'sql', label: 'reads' });
  });

  it('an existing portless entry for the base edge is the one edited, and is deleted when reduced', () => {
    const c0 = ctx({ edges: [{ from: { node: 'api' }, to: { node: 'db' }, label: 'reads' }] });
    const edited = data(patchUpdateEdge(c0, apiDb, { protocol: 'grpc' }));
    expect(edited.edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, label: 'reads', protocol: 'grpc' }]);
    const reduced = data(patchUpdateEdge(c0, apiDb, { label: undefined }));
    expect(reduced.edges).toEqual([]);
  });

  it('edge lists follow the list rules', () => {
    const out = data(patchUpdateEdge(ctx({}), { from: { node: 'db' }, to: { node: 'api' } }, { entities: ['User', 'Order'] }));
    expect(out.edges).toEqual([{ from: { node: 'db' }, to: { node: 'api' }, entities: { append: ['Order'] } }]);
  });

  it('callback: set on a base edge writes only that field; clearing restores the base', () => {
    const set = data(patchUpdateEdge(ctx({}), apiDb, { callback: true }));
    expect(set.edges).toEqual([{ ...apiDb, callback: true }]);
    expect(shown(set).edges![0]).toMatchObject({ callback: true });
  });

  it('callback: clearing on a base edge that has it writes null, or drops the entry', () => {
    const baseCb = c({ ...base, edges: [{ from: { node: 'api' }, to: { node: 'db' }, callback: true }] });
    const mk = (patch: Record<string, unknown>): PatchCtx => {
      const p = c(patch);
      const combined = composeCanvas({ canvasId: ROOT, baseName: 'core', base: baseCb, own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true } })!;
      return { patch: p, base: baseCb, combined };
    };
    const cleared = data(patchUpdateEdge(mk({}), { from: { node: 'api' }, to: { node: 'db' } }, { callback: undefined }));
    expect(cleared.edges).toEqual([{ from: { node: 'api' }, to: { node: 'db' }, callback: null }]);
    const combined = composeCanvas({ canvasId: ROOT, baseName: 'core', base: baseCb, own: { data: cleared, filePath: 'archcanvas/main.yaml', isPatch: true } })!;
    expect(combined.canvas.edges![0].callback).toBeUndefined();
    // A set then clear on a base edge without the flag leaves no entry.
    const c1 = ctx({ edges: [{ ...apiDb, callback: true }] });
    expect(data(patchUpdateEdge(c1, apiDb, { callback: undefined })).edges).toEqual([]);
  });

  it('removeEdge on a base edge writes remove: true', () => {
    const out = data(patchRemoveEdge(ctx({}), apiDb));
    expect(out.edges).toEqual([{ ...apiDb, remove: true }]);
    expect(shown(out).edges!.some((e) => e.from.node === 'api' && e.to.node === 'db')).toBe(false);
  });

  it('removeEdge replaces an existing enrichment entry with the ported remove entry', () => {
    const out = data(patchRemoveEdge(ctx({ edges: [{ from: { node: 'api' }, to: { node: 'db' }, label: 'x' }] }), apiDb));
    expect(out.edges).toEqual([{ ...apiDb, remove: true }]);
  });

  it('an added edge is edited and removed as today', () => {
    const c0 = ctx({
      nodes: [{ id: 'cache', type: 'data/cache', add: true }],
      edges: [{ from: { node: 'api' }, to: { node: 'cache' }, add: true }],
    });
    expect(data(patchUpdateEdge(c0, { from: { node: 'api' }, to: { node: 'cache' } }, { label: 'l' })).edges).toEqual([
      { from: { node: 'api' }, to: { node: 'cache' }, add: true, label: 'l' },
    ]);
    expect(data(patchRemoveEdge(c0, { from: { node: 'api' }, to: { node: 'cache' } })).edges).toEqual([]);
  });

  it('an edge the combined canvas does not hold is EDGE_NOT_FOUND', () => {
    expect(patchUpdateEdge(ctx({}), { from: { node: 'db' }, to: { node: 'svc' } }, { label: 'x' })).toEqual({ ok: false, error: { code: 'EDGE_NOT_FOUND', from: 'db', to: 'svc' } });
    expect(patchRemoveEdge(ctx({}), { from: { node: 'db' }, to: { node: 'svc' } })).toEqual({ ok: false, error: { code: 'EDGE_NOT_FOUND', from: 'db', to: 'svc' } });
  });

  it('addEdge between two base nodes appends the edge as given, after checking it on the combined canvas', () => {
    const edge = { from: { node: 'db' }, to: { node: 'svc' }, add: true } as Edge;
    expect(data(patchAddEdge(ctx({}), edge)).edges).toEqual([edge]);
    expect(patchAddEdge(ctx({}), { ...apiDb, add: true } as Edge)).toEqual({
      ok: false, error: { code: 'DUPLICATE_EDGE', from: 'api', to: 'db' },
    });
    expect(patchAddEdge(ctx({}), { from: { node: 'api' }, to: { node: 'zzz' }, add: true } as Edge)).toMatchObject({
      ok: false, error: { code: 'EDGE_ENDPOINT_NOT_FOUND' },
    });
  });

  it('redrawing a base edge this patch removed deletes the removal, so the base edge is back', () => {
    const before = { edges: [{ from: { node: 'db' }, to: { node: 'svc' }, add: true }] };
    const removed = data(patchRemoveEdge(ctx(before), apiDb));
    expect(removed.edges).toEqual([...before.edges, { ...apiDb, remove: true }]);

    const redrawn = data(patchAddEdge(ctx(removed as never), { ...apiDb, add: true } as Edge));
    expect(redrawn).toEqual(before);
    expect(shown(redrawn).edges).toContainEqual({ ...apiDb, protocol: 'sql' });
  });

  it('a portless removal of a base edge with ports is found by the edge it removed', () => {
    const redrawn = data(patchAddEdge(ctx({ edges: [{ from: { node: 'api' }, to: { node: 'db' }, remove: true }] }), { ...apiDb, add: true } as Edge));
    expect(redrawn.edges).toEqual([]);
  });

  it('redrawing a removed base edge with other ports adds an edge beside the removal', () => {
    const c0 = ctx({ edges: [{ ...apiDb, remove: true }] });
    const other = { from: { node: 'api', port: 'admin' }, to: { node: 'db' }, add: true } as Edge;
    const out = data(patchAddEdge(c0, other));
    expect(out.edges).toEqual([{ ...apiDb, remove: true }, other]);
    expect(shown(out).edges!.filter((e) => e.from.node === 'api' && e.to.node === 'db')).toEqual([
      { from: { node: 'api', port: 'admin' }, to: { node: 'db' } },
    ]);
  });
});

describe('patch edges between the same two nodes that differ by port', () => {
  const p1 = { from: { node: 'api', port: 'p1' }, to: { node: 'db' }, label: 'one' };
  const p2 = { from: { node: 'api', port: 'p2' }, to: { node: 'db' }, label: 'two' };
  const twoEdges = c({ ...base, edges: [p1, p2] });
  const combine = (p: Canvas) =>
    composeCanvas({ canvasId: ROOT, baseName: 'core', base: twoEdges, own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true } })!;
  const mk = (patch: Record<string, unknown>): PatchCtx => {
    const p = c(patch);
    return { patch: p, base: twoEdges, combined: combine(p) };
  };
  const second = { from: { node: 'api', port: 'p2' }, to: { node: 'db' } };

  it('updateEdge on the second base edge writes an entry for it alone', () => {
    const out = data(patchUpdateEdge(mk({}), second, { label: 'changed' }));
    expect(out.edges).toEqual([{ ...second, label: 'changed' }]);
    expect(combine(out).canvas.edges).toEqual([p1, { ...p2, label: 'changed' }]);
  });

  it('removeEdge on the second base edge removes it alone', () => {
    const out = data(patchRemoveEdge(mk({}), second));
    expect(out.edges).toEqual([{ ...second, remove: true }]);
    expect(combine(out).canvas.edges).toEqual([p1]);
  });

  it('an added edge beside them is edited and removed alone', () => {
    const p3 = { from: { node: 'api', port: 'p3' }, to: { node: 'db' }, add: true };
    const ref = { from: { node: 'api', port: 'p3' }, to: { node: 'db' } };
    const c0 = mk({ edges: [p3] });
    expect(data(patchUpdateEdge(c0, ref, { label: 'three' })).edges).toEqual([{ ...p3, label: 'three' }]);
    const removed = data(patchRemoveEdge(c0, ref));
    expect(removed.edges).toEqual([]);
    expect(combine(removed).canvas.edges).toEqual([p1, p2]);
  });
});

describe('patch entities', () => {
  it('entities follow the same rules', () => {
    const created = data(patchUpdateEntity(ctx({}), 'User', { description: 'someone' }));
    expect(created.entities).toEqual([{ name: 'User', description: 'someone' }]);

    const appended = data(patchUpdateEntity(ctx({}), 'User', { codeRefs: ['src/user.ts', 'src/u2.ts'] }));
    expect(appended.entities).toEqual([{ name: 'User', codeRefs: { append: ['src/u2.ts'] } }]);

    const reduced = data(patchUpdateEntity(ctx({ entities: [{ name: 'User', description: 'someone' }] }), 'User', {
      description: 'a user', codeRefs: ['src/user.ts'],
    }));
    expect(reduced.entities).toEqual([]);

    const removed = data(patchRemoveEntity(ctx({ entities: [{ name: 'Order', description: 'x' }] }), 'Order'));
    expect(removed.entities).toEqual([{ name: 'Order', remove: true }]);
    expect(entity(shown(removed), 'Order')).toBeUndefined();
  });

  it('removing a base entity a base edge uses is ENTITY_IN_USE and writes nothing', () => {
    const r = patchRemoveEntity(ctx({}), 'User');
    expect(r).toMatchObject({ ok: false, error: { code: 'ENTITY_IN_USE', name: 'User' } });
  });

  it('an added entity is edited and removed as today', () => {
    const c0 = ctx({ entities: [{ name: 'Invoice', add: true }] });
    expect(data(patchUpdateEntity(c0, 'Invoice', { description: 'd' })).entities).toEqual([{ name: 'Invoice', add: true, description: 'd' }]);
    expect(data(patchRemoveEntity(c0, 'Invoice')).entities).toEqual([]);
  });

  it('an added entity that reuses a removed base name: edits target its add entry and keep the removal', () => {
    const c0 = ctx({ entities: [{ name: 'Order', remove: true }, { name: 'Order', add: true }] });
    expect(data(patchUpdateEntity(c0, 'Order', { description: 'mine' })).entities).toEqual([
      { name: 'Order', remove: true }, { name: 'Order', add: true, description: 'mine' },
    ]);
    expect(data(patchRemoveEntity(c0, 'Order')).entities).toEqual([{ name: 'Order', remove: true }]);
  });

  it('patchCheckNewEntity rejects a name the combined canvas holds', () => {
    expect(patchCheckNewEntity(ctx({}), 'User')).toEqual({ ok: false, error: { code: 'DUPLICATE_ENTITY', name: 'User' } });
    expect(patchCheckNewEntity(ctx({}), 'Invoice')).toBeNull();
  });
});

describe('patchCheckNewId', () => {
  it('patchCheckNewId rejects a base id', () => {
    expect(patchCheckNewId(ctx({}), 'api')).toEqual({ ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'api' } });
    expect(patchCheckNewId(ctx({}), 'svc')).toEqual({ ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'svc' } });
    expect(patchCheckNewId(ctx({ nodes: [{ id: 'cache', type: 'data/cache', add: true }] }), 'cache')).toEqual({
      ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'cache' },
    });
    expect(patchCheckNewId(ctx({}), 'fresh')).toBeNull();
  });
});

describe('undo after a field returns to its base value', () => {
  /** set -> set back to base -> undo must restore the state after the first set, once; redo must delete the entry again. */
  function roundTrip(
    first: (ctx0: PatchCtx) => EngineResult,
    second: (ctx1: PatchCtx) => EngineResult,
  ): { afterSet: Canvas; afterBack: Canvas; undone: Canvas; redone: Canvas } {
    const r1 = first(ctx({}));
    if (!r1.ok) throw new Error('step 1');
    const r2 = second(ctx(r1.data as unknown as Record<string, unknown>));
    if (!r2.ok) throw new Error('step 2');
    const undone = applyPatches(r2.data, r2.inversePatches);
    const redone = applyPatches(undone, r2.patches);
    return { afterSet: r1.data, afterBack: r2.data, undone, redone };
  }

  const apiDb = { from: { node: 'api', port: 'http-out' }, to: { node: 'db', port: 'sql-in' } };

  it('edge scalar: protocol back to the base value', () => {
    const t = roundTrip(
      (x) => patchUpdateEdge(x, apiDb, { protocol: 'grpc' }),
      (x) => patchUpdateEdge(x, apiDb, { protocol: 'sql' }),
    );
    expect(t.afterSet.edges).toEqual([{ ...apiDb, protocol: 'grpc' }]);
    expect(t.afterBack.edges).toEqual([]);
    expect(t.undone).toEqual(t.afterSet);
    expect(t.undone.edges).toHaveLength(1);
    expect(t.redone).toEqual(t.afterBack);
  });

  it('edge scalar: label cleared back to the base (no label)', () => {
    const t = roundTrip(
      (x) => patchUpdateEdge(x, apiDb, { label: 'y' }),
      (x) => patchUpdateEdge(x, apiDb, { label: undefined }),
    );
    expect(t.undone).toEqual(t.afterSet);
    expect(t.undone.edges).toHaveLength(1);
    expect(t.redone).toEqual(t.afterBack);
  });

  it('node scalar: displayName back to the base value', () => {
    const t = roundTrip(
      (x) => patchUpdateNode(x, 'api', { displayName: 'Other' }),
      (x) => patchUpdateNode(x, 'api', { displayName: 'API' }),
    );
    expect(t.afterSet.nodes).toEqual([{ id: 'api', displayName: 'Other' }]);
    expect(t.undone).toEqual(t.afterSet);
    expect(t.undone.nodes).toHaveLength(1);
    expect(t.redone).toEqual(t.afterBack);
  });

  it('node args: a key back to the base value', () => {
    const t = roundTrip(
      (x) => patchUpdateNode(x, 'api', { args: { runtime: 'bun', replicas: 2 } }),
      (x) => patchUpdateNode(x, 'api', { args: { runtime: 'node', replicas: 2 } }),
    );
    expect(t.undone).toEqual(t.afterSet);
    expect(t.undone.nodes).toHaveLength(1);
    expect(t.redone).toEqual(t.afterBack);
  });
});

describe('an edge with a port on one end only, next to one with both ports', () => {
  const halfBase = c({
    nodes: [{ id: 'a', type: 'compute/service' }, { id: 'b', type: 'compute/service' }],
    edges: [
      { from: { node: 'a', port: 'p' }, to: { node: 'b', port: 'x' }, label: 'both' },
      { from: { node: 'a', port: 'p' }, to: { node: 'b' }, label: 'from-only' },
    ],
  });
  const halfCtx = (): PatchCtx => {
    const patch = c({ edges: [] });
    const combined = composeCanvas({ canvasId: ROOT, baseName: 'core', base: halfBase, own: { data: patch, filePath: 'archcanvas/main.yaml', isPatch: true } })!;
    return { patch, base: halfBase, combined };
  };
  const shown = (patch: Canvas) =>
    (composeCanvas({ canvasId: ROOT, baseName: 'core', base: halfBase, own: { data: patch, filePath: 'archcanvas/main.yaml', isPatch: true } })!.canvas.edges ?? [])
      .map((e) => `${e.from.port ?? ''}>${e.to.port ?? ''} ${e.label}`);
  const fromOnly = { from: { node: 'a', port: 'p' }, to: { node: 'b' } };

  it('editing it edits it, not its sibling', () => {
    const r = patchUpdateEdge(halfCtx(), fromOnly, { label: 'EDITED' });
    if (!r.ok) throw new Error(r.error.code);
    expect(shown(r.data)).toEqual(['p>x both', 'p> EDITED']);
  });

  it('removing it removes it, not its sibling', () => {
    const r = patchRemoveEdge(halfCtx(), fromOnly);
    if (!r.ok) throw new Error(r.error.code);
    expect(shown(r.data)).toEqual(['p>x both']);
  });
});

describe('patchRemoveNode scrubs zone contains', () => {
  const zbase = c({
    nodes: [
      { id: 'api', type: 'compute/service' },
      { id: 'edge', type: 'zone/group', contains: ['api'] },
      { id: 'inner', type: 'zone/group' },
    ],
  });
  const zctx = (patch: Record<string, unknown>): PatchCtx => {
    const p = c(patch);
    const combined = composeCanvas({
      canvasId: ROOT,
      baseName: 'core',
      base: zbase,
      own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true },
    })!;
    return { patch: p, base: zbase, combined };
  };
  const reshow = (patch: Canvas) => zctx(patch as unknown as Record<string, unknown>).combined.canvas;
  const members = (canvas: Canvas, id: string) => ((node(canvas, id)?.contains as string[] | undefined) ?? []);
  const own = (id: string) => ({ id, type: 'compute/service', add: true });

  it('append list shrinks, then the contains key and the empty entry go', () => {
    const start = { nodes: [own('a'), own('b'), { id: 'edge', contains: { append: ['a', 'b'] }, description: 'keep' }] };
    const first = data(patchRemoveNode(zctx(start), 'a'));
    expect(first.nodes).toEqual([own('b'), { id: 'edge', contains: { append: ['b'] }, description: 'keep' }]);
    expect(members(reshow(first), 'edge')).toEqual(['api', 'b']);

    const second = data(patchRemoveNode(zctx(first as never), 'b'));
    expect(second.nodes).toEqual([{ id: 'edge', description: 'keep' }]);
    expect(members(reshow(second), 'edge')).toEqual(['api']);
  });

  it('an entry left with only its id is removed', () => {
    const out = data(patchRemoveNode(zctx({ nodes: [own('a'), { id: 'edge', contains: { append: ['a'] } }] }), 'a'));
    expect(out.nodes).toEqual([]);
    expect(reshow(out)).toEqual(zbase);
  });

  it('a bare list on a base zone loses the id; other fields and nodes survive', () => {
    const out = data(patchRemoveNode(zctx({
      nodes: [own('a'), { id: 'edge', description: 'd', contains: ['api', 'a', 'a'] }],
    }), 'a'));
    expect(out.nodes).toEqual([{ id: 'edge', description: 'd', contains: ['api'] }]);
    expect(members(reshow(out), 'edge')).toEqual(['api']);
    expect(node(reshow(out), 'edge')?.description).toBe('d');
  });

  it('an added zone with a plain list and a nested added zone both lose the id', () => {
    const out = data(patchRemoveNode(zctx({
      nodes: [
        own('a'),
        { id: 'z', type: 'zone/group', add: true, contains: ['a', 'api'] },
        { id: 'inner', contains: { append: ['a', 'z'] } },
      ],
    }), 'a'));
    expect(out.nodes).toEqual([
      { id: 'z', type: 'zone/group', add: true, contains: ['api'] },
      { id: 'inner', contains: { append: ['z'] } },
    ]);
    const shownCanvas = reshow(out);
    expect(members(shownCanvas, 'z')).toEqual(['api']);
    expect(members(shownCanvas, 'inner')).toEqual(['z']);
  });

  it('removing a base node drops it from the patch\'s own lists, as a delete without the base does', () => {
    const b0 = c({
      nodes: [
        { id: 'web', type: 'compute/service' },
        { id: 'worker', type: 'compute/service' },
        { id: 'inner', type: 'zone/group' },
        { id: 'outer', type: 'zone/group' },
      ],
    });
    const mk = (patch: Record<string, unknown>): PatchCtx => {
      const p = c(patch);
      const combined = composeCanvas({ canvasId: ROOT, baseName: 'core', base: b0, own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true } })!;
      return { patch: p, base: b0, combined };
    };
    const zone = { id: 'z', type: 'zone/group', add: true };
    // An added zone's bare list and an append on a base zone both lose the id; an emptied list stays [].
    const lists = data(patchRemoveNode(mk({
      nodes: [{ ...zone, contains: ['web', 'worker'] }, { id: 'inner', contains: { append: ['web'] } }],
    }), 'web'));
    expect(lists.nodes).toEqual([{ ...zone, contains: ['worker'] }, { id: 'inner', contains: [] }, { id: 'web', remove: true }]);
  });

  it('removing a base node needs no contains write', () => {
    const out = data(patchRemoveNode(zctx({ nodes: [{ id: 'edge', contains: { append: ['x'] } }] }), 'api'));
    expect(out.nodes).toEqual([{ id: 'edge', contains: { append: ['x'] } }, { id: 'api', remove: true }]);
  });
});

describe('patchRemoveNode scrubs zone acceptsFrom', () => {
  const zbase = c({
    nodes: [
      { id: 'api', type: 'compute/service' },
      { id: 'edge', type: 'zone/group', trust: 'low', acceptsFrom: ['inner'] },
      { id: 'inner', type: 'zone/group', trust: 'high' },
    ],
  });
  const zctx = (patch: Record<string, unknown>): PatchCtx => {
    const p = c(patch);
    const combined = composeCanvas({
      canvasId: ROOT,
      baseName: 'core',
      base: zbase,
      own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true },
    })!;
    return { patch: p, base: zbase, combined };
  };
  const reshow = (patch: Canvas) => zctx(patch as unknown as Record<string, unknown>).combined.canvas;
  const own = (id: string) => ({ id, type: 'zone/group', trust: 'x', add: true });
  const accepts = (canvas: Canvas, id: string) => (node(canvas, id)?.acceptsFrom as string[] | undefined) ?? [];

  it('append list shrinks, then the key and the empty entry go; no dangling id after each write', () => {
    const start = { nodes: [own('a'), own('b'), { id: 'edge', acceptsFrom: { append: ['a', 'b'] }, description: 'keep' }] };
    const first = data(patchRemoveNode(zctx(start), 'a'));
    expect(first.nodes).toEqual([own('b'), { id: 'edge', acceptsFrom: { append: ['b'] }, description: 'keep' }]);
    expect(accepts(reshow(first), 'edge')).toEqual(['inner', 'b']);
    const second = data(patchRemoveNode(zctx(first as never), 'b'));
    expect(second.nodes).toEqual([{ id: 'edge', description: 'keep' }]);
    expect(accepts(reshow(second), 'edge')).toEqual(['inner']);
    // 'edge' has a base list, so its key goes and the base list applies.
    const third = data(patchRemoveNode(zctx({ nodes: [own('a'), { id: 'edge', acceptsFrom: { append: ['a'] } }] }), 'a'));
    expect(third.nodes).toEqual([]);
    expect(reshow(third)).toEqual(zbase);
  });

  it('an emptied append on a base zone with no list of its own becomes [], so acceptsFrom stays closed', () => {
    const out = data(patchRemoveNode(zctx({ nodes: [own('a'), { id: 'inner', acceptsFrom: { append: ['a'] } }] }), 'a'));
    expect(out.nodes).toEqual([{ id: 'inner', acceptsFrom: [] }]);
    expect(accepts(reshow(out), 'inner')).toEqual([]);
    expect(node(reshow(out), 'inner')?.acceptsFrom).toEqual([]);
  });

  it('an emptied contains append on a base entry with no list becomes [] and the node stays a zone', () => {
    const out = data(patchRemoveNode(zctx({ nodes: [own('a'), { id: 'inner', contains: { append: ['a'] } }] }), 'a'));
    expect(out.nodes).toEqual([{ id: 'inner', contains: [] }]);
    expect(node(reshow(out), 'inner')?.contains).toEqual([]);
  });

  it('a bare list is scrubbed; an emptied bare list stays []', () => {
    const out = data(patchRemoveNode(zctx({ nodes: [own('a'), { id: 'edge', description: 'd', acceptsFrom: ['a', 'inner', 'a'] }] }), 'a'));
    expect(out.nodes).toEqual([{ id: 'edge', description: 'd', acceptsFrom: ['inner'] }]);
    const only = data(patchRemoveNode(zctx({ nodes: [own('a'), { id: 'edge', acceptsFrom: ['a'] }] }), 'a'));
    expect(only.nodes).toEqual([{ id: 'edge', acceptsFrom: [] }]);
    expect(accepts(reshow(only), 'edge')).toEqual([]);
  });

  it('an added zone with acceptsFrom loses the id and stays', () => {
    const out = data(patchRemoveNode(zctx({ nodes: [own('a'), { ...own('z'), acceptsFrom: ['a', 'inner'] }] }), 'a'));
    expect(out.nodes).toEqual([{ ...own('z'), acceptsFrom: ['inner'] }]);
  });

  it('removing a zone leaves an unknown default key untouched', () => {
    const start = c({ default: 'a', nodes: [own('a')] });
    const out = data(patchRemoveNode(zctx(start as never), 'a'));
    expect((out as { default?: unknown }).default).toBe('a');
    expect(out.nodes).toEqual([]);
    // Undo restores the zone.
    const r = patchRemoveNode(zctx(start as never), 'a');
    if (!r.ok) throw new Error('expected ok');
    expect(applyPatches(r.data, r.inversePatches)).toEqual(start);
  });

  it('removing a base zone writes only the removal; its refs are dropped on resolve', () => {
    const out = data(patchRemoveNode(zctx({}), 'inner'));
    expect(out.nodes).toEqual([{ id: 'inner', remove: true }]);
    expect(accepts(reshow(out), 'edge')).toEqual([]);
  });
});

describe('patch edges that name jobs', () => {
  const jobBase = c({
    nodes: [
      { id: 'svc', type: 'compute/service' },
      { id: 'pg', type: 'compute/service' },
    ],
    edges: [
      { from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' } },
      { from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } },
    ],
  });
  const jobCtx = (patch: Canvas = c({})): PatchCtx => {
    const combined = composeCanvas({
      canvasId: ROOT,
      baseName: 'core',
      base: jobBase,
      own: { data: patch, filePath: 'archcanvas/main.yaml', isPatch: true },
    })!;
    return { patch, base: jobBase, combined };
  };
  const jobShown = (patch: Canvas) => jobCtx(patch).combined.canvas;
  const embeddings = { from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } };

  it('patchRemoveEdge removes only the arrow with that job, and the entry carries the job', () => {
    const out = data(patchRemoveEdge(jobCtx(), embeddings));
    expect(out.edges).toEqual([{ ...embeddings, remove: true }]);
    const left = jobShown(out).edges!;
    expect(left).toHaveLength(1);
    expect(left[0].to).toEqual({ node: 'pg', job: 'orders-db' });
  });

  it('patchUpdateEdge changes only the arrow with that job, and the entry carries the job', () => {
    const out = data(patchUpdateEdge(jobCtx(), embeddings, { label: 'search' }));
    expect(out.edges).toEqual([{ ...embeddings, label: 'search' }]);
    const [orders, emb] = jobShown(out).edges! as Edge[];
    expect(orders.label).toBeUndefined();
    expect(emb.label).toBe('search');
  });
});

describe('patchJobEdit', () => {
  const stackBase = c({
    nodes: [
      { id: 'svc', type: 'compute/service' },
      { id: 'db', type: 'data/database' },
      { id: 'vpc', type: 'zone/network', contains: ['svc'] },
    ],
  });
  const stackCtx = (patch: Record<string, unknown>): PatchCtx => {
    const p = c(patch);
    const combined = composeCanvas({
      canvasId: ROOT,
      baseName: 'core',
      base: stackBase,
      own: { data: p, filePath: 'archcanvas/main.yaml', isPatch: true },
    })!;
    return { patch: p, base: stackBase, combined, registry: stackRegistry() };
  };
  const PG = { id: 'pg', type: 'test-stack/server', add: true, jobs: [{ type: 'data/database', name: 'database' }] };
  const BOX = { id: 'orders-db', type: 'data/database', add: true, args: { engine: 'PostgreSQL' } };
  const patch = {
    nodes: [BOX, PG, { id: 'vpc', contains: { append: ['orders-db', 'pg'] } }],
    edges: [{ from: { node: 'svc' }, to: { node: 'orders-db' }, add: true }],
  };

  it('patchJobEdit refuses BASE_NODE_JOBS for a base node, and merges two added nodes, dropping the box from a base zone\'s { append }', () => {
    expect(patchJobEdit(stackCtx(patch), { kind: 'merge', boxId: 'db', stackId: 'pg', name: 'db' }))
      .toEqual({ ok: false, error: { code: 'BASE_NODE_JOBS', nodeId: 'db' } });

    const out = data(patchJobEdit(stackCtx(patch), { kind: 'merge', boxId: 'orders-db', stackId: 'pg', name: 'orders-db' }));
    expect(out.nodes).toEqual([
      { ...PG, jobs: [{ type: 'data/database', name: 'orders-db', args: { engine: 'PostgreSQL' } }] },
      { id: 'vpc', contains: { append: ['pg'] } },
    ]);
    expect(out.edges).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'orders-db' }, add: true }]);

    const combined = stackCtx(out as never).combined.canvas;
    expect(node(combined, 'vpc')?.contains).toEqual(['svc', 'pg']);
    expect(node(combined, 'orders-db')).toBeUndefined();
  });

  it('names a base stack when only the box was added, and a missing node is NODE_NOT_FOUND', () => {
    expect(patchJobEdit(stackCtx(patch), { kind: 'merge', boxId: 'orders-db', stackId: 'svc', name: 'x' }))
      .toEqual({ ok: false, error: { code: 'BASE_NODE_JOBS', nodeId: 'svc' } });
    expect(patchJobEdit(stackCtx(patch), { kind: 'merge', boxId: 'nope', stackId: 'pg', name: 'x' }))
      .toEqual({ ok: false, error: { code: 'NODE_NOT_FOUND', nodeId: 'nope' } });
  });

  const ORDERS = { type: 'data/database', name: 'orders', args: { engine: 'PostgreSQL' } };
  const jobsPatch = {
    nodes: [
      { ...PG, jobs: [ORDERS, { type: 'ai/vector-store', name: 'embeddings' }] },
      { ...PG, id: 'pg2' },
      { id: 'vpc', contains: { append: ['pg'] } },
    ],
    edges: [{ from: { node: 'svc' }, to: { node: 'pg', job: 'orders' }, add: true }],
  };

  it("patchJobEdit moves, splits and renames jobs on added nodes; the split box is added, and joins a base zone's { append }", () => {
    const moved = valid(data(patchJobEdit(stackCtx(jobsPatch), { kind: 'move', fromId: 'pg', job: 'orders', toId: 'pg2', name: 'orders' })));
    expect(node(moved, 'pg2')?.jobs).toEqual([ORDERS]);
    expect(moved.edges).toEqual([{ from: { node: 'svc' }, to: { node: 'pg2', job: 'orders' }, add: true }]);

    const split = valid(data(patchJobEdit(stackCtx(jobsPatch), { kind: 'split', nodeId: 'pg', job: 'orders', newId: 'orders-db' })));
    expect(node(split, 'orders-db')).toEqual({ id: 'orders-db', type: 'data/database', args: { engine: 'PostgreSQL' }, add: true });
    expect(node(split, 'vpc')).toEqual({ id: 'vpc', contains: { append: ['pg', 'orders-db'] } });
    expect(split.edges).toEqual([{ from: { node: 'svc' }, to: { node: 'orders-db' }, add: true }]);
    expect(node(stackCtx(split as never).combined.canvas, 'vpc')?.contains).toEqual(['svc', 'pg', 'orders-db']);

    const renamed = valid(data(patchJobEdit(stackCtx(jobsPatch), { kind: 'rename', nodeId: 'pg', job: 'orders', name: 'billing' })));
    expect(renamed.edges).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'billing' }, add: true }]);
  });

  it("with no registry loaded, patchJobEdit refuses a split as it does a merge or a move, and still renames", () => {
    // pg does one job, so with no types its own-port arrow would look like the job's and move to the box.
    const onePatch = {
      nodes: [{ ...PG, jobs: [ORDERS] }, { ...PG, id: 'pg2' }, { id: 'obj', type: 'compute/service', add: true }],
      edges: [{ from: { node: 'pg', port: 'backup-out' }, to: { node: 'obj' }, add: true }],
    };
    const noTypes: PatchCtx = { ...stackCtx(onePatch), registry: undefined };
    const notImplemented = (nodeId: string) => ({ ok: false, error: { code: 'JOB_NOT_IMPLEMENTED', nodeId, type: 'data/database' } });
    expect(patchJobEdit(noTypes, { kind: 'split', nodeId: 'pg', job: 'orders', newId: 'orders-db' })).toEqual(notImplemented('pg'));
    expect(patchJobEdit(noTypes, { kind: 'move', fromId: 'pg', job: 'orders', toId: 'pg2', name: 'orders' })).toEqual(notImplemented('pg2'));
    expect(patchJobEdit(noTypes, { kind: 'split', nodeId: 'pg', job: 'nope', newId: 'x' }))
      .toEqual({ ok: false, error: { code: 'JOB_NOT_FOUND', nodeId: 'pg', job: 'nope' } });
    const renamed = valid(data(patchJobEdit(noTypes, { kind: 'rename', nodeId: 'pg', job: 'orders', name: 'billing' })));
    expect(node(renamed, 'pg')?.jobs).toEqual([{ ...ORDERS, name: 'billing' }]);
    expect(renamed.edges).toEqual(onePatch.edges);
  });

  it("patchJobEdit refuses a base node for a move, split or rename, and a split onto a base node's id", () => {
    const refused = (nodeId: string) => ({ ok: false, error: { code: 'BASE_NODE_JOBS', nodeId } });
    expect(patchJobEdit(stackCtx(jobsPatch), { kind: 'move', fromId: 'pg', job: 'orders', toId: 'db', name: 'orders' }))
      .toEqual(refused('db'));
    expect(patchJobEdit(stackCtx(jobsPatch), { kind: 'split', nodeId: 'db', job: 'orders', newId: 'x' })).toEqual(refused('db'));
    expect(patchJobEdit(stackCtx(jobsPatch), { kind: 'rename', nodeId: 'db', job: 'orders', name: 'x' })).toEqual(refused('db'));
    expect(patchJobEdit(stackCtx(jobsPatch), { kind: 'split', nodeId: 'pg', job: 'orders', newId: 'svc' }))
      .toEqual({ ok: false, error: { code: 'DUPLICATE_NODE_ID', nodeId: 'svc' } });
  });
});
