import { describe, it, expect, beforeEach } from 'vitest';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { getFrameModel } from '@/store/frameModel';
import { mergeAsk, mergeRequest, mergeTarget, stackAt, stackDropOf } from '@/store/mergeDrop';
import type { Session } from '@/session';
import { createTestSession } from '../../helpers/session';
import { stackRegistry } from '../../helpers/stackTypes';

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.types.setState({ registry: stackRegistry() });
});

const ROOT = ROOT_CANVAS_KEY;
const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const at = (x: number, y: number) => ({ position: { x, y } });

function open(own: Canvas, opts: { extends?: string } = {}) {
  const loaded = { filePath: 'archcanvas/main.yaml', data: own };
  session.file.setState({
    project: {
      root: loaded,
      canvases: new Map([[ROOT, loaded]]),
      byFile: new Map([['archcanvas/main.yaml', loaded]]),
      errors: [],
      ...opts,
    } as never,
    dirtyCanvases: new Set(),
  });
  session.base.getState().reset();
}

const stack = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
  ({ id, type: 'test-stack/server', ...at(x, y), ...extra });
const dropOf = (boxId: string) => stackDropOf(session, ROOT, getFrameModel(session, ROOT)!, boxId);

describe('stackDropOf', () => {
  it('lists the nodes that can take the box as a job, with their boxes, in drawing order', () => {
    open(c({
      nodes: [
        { id: 'box', type: 'data/database', ...at(0, 300) },
        stack('pg', 0, 0),
        { id: 'svc', type: 'compute/service', ...at(400, 0) },
        stack('pg2', 800, 0),
      ],
    }));
    expect(dropOf('box')).toEqual({
      boxId: 'box',
      size: { width: 120, height: 52 },
      stacks: [
        { id: 'pg', box: { x: 0, y: 0, width: 120, height: 52 } },
        { id: 'pg2', box: { x: 800, y: 0, width: 120, height: 52 } },
      ],
    });
  });

  it('offers nothing before the types are loaded, for a zone, or for a box no node can take', () => {
    open(c({
      nodes: [
        { id: 'vpc', type: 'zone/network', contains: [] },
        { id: 'box', type: 'data/database', ...at(0, 300) },
        { id: 'svc', type: 'compute/service', ...at(400, 300) },
        stack('pg', 0, 0),
      ],
    }));
    expect(dropOf('vpc')).toBeUndefined();
    expect(dropOf('svc')).toBeUndefined();
    session.types.setState({ registry: null });
    expect(dropOf('box')).toBeUndefined();
  });

  it('stackAt finds the stack under the box dropped at a point', () => {
    open(c({ nodes: [{ id: 'box', type: 'data/database', ...at(0, 300) }, stack('pg', 0, 0)] }));
    const drop = dropOf('box')!;
    expect(stackAt(drop, { x: 10, y: 10 })).toBe('pg');
    expect(stackAt(drop, { x: 10, y: 200 })).toBeUndefined();
  });
});

describe('mergeTarget', () => {
  const target = (dragged: [string, { x: number; y: number }][]) =>
    mergeTarget(session, ROOT, getFrameModel(session, ROOT)!, new Map(dragged));

  it('merges a single box dropped on a node that can take it, and nothing else', () => {
    open(c({
      nodes: [
        { id: 'box', type: 'data/database', ...at(0, 300) },
        { id: 'other', type: 'data/database', ...at(400, 300) },
        stack('pg', 0, 0),
      ],
    }));
    expect(target([['box', { x: 10, y: 10 }]])).toEqual({ boxId: 'box', stackId: 'pg' });
    expect(target([['box', { x: 10, y: 200 }]])).toBeUndefined();
    // Two boxes dragged together never merge, even with one over a stack.
    expect(target([['box', { x: 10, y: 10 }], ['other', { x: 400, y: 300 }]])).toBeUndefined();
  });
});

describe('mergeRequest', () => {
  it('asks for the job name, with the replaced job, the dropped arrows and the references that break', () => {
    open(c({
      nodes: [
        { id: 'orders-db', type: 'data/database', displayName: 'Orders DB', ...at(0, 300) },
        stack('pg', 0, 0, { displayName: 'Postgres', jobs: [{ type: 'data/database', name: 'database' }, { type: 'ai/vector-store', name: 'vectors' }] }),
        { id: 'gw', type: 'compute/service', ...at(400, 0), enforcedBy: [{ kind: 'waf', node: 'main:orders-db' }] },
      ],
      edges: [
        { from: { node: 'orders-db' }, to: { node: 'pg' } },
        { from: { node: 'pg' }, to: { node: 'orders-db' } },
      ],
    }));
    expect(mergeRequest(session, ROOT, 'orders-db', 'pg')).toEqual({
      kind: 'merge',
      title: "Make 'Orders DB' a job of 'Postgres'?",
      nameLabel: 'Job name',
      proposed: 'orders-db',
      taken: ['vectors'],
      notes: [
        "Replaces the unused job 'database'.",
        "2 arrows between 'Orders DB' and 'Postgres' will be removed.",
        "Still points at 'main:orders-db': enforcedBy (waf) on main:gw",
      ],
      confirmLabel: 'Merge',
    });
  });

  it('names the nodes by id when they have no display name, and has no notes for a plain merge', () => {
    open(c({
      nodes: [
        { id: 'Vectors', type: 'ai/vector-store', ...at(0, 300) },
        stack('pg', 0, 0, { jobs: [{ type: 'data/database', name: 'vectors', displayName: 'kept' }] }),
        { id: 'svc', type: 'compute/service', ...at(400, 0) },
      ],
      edges: [{ from: { node: 'svc' }, to: { node: 'Vectors' } }],
    }));
    const req = mergeRequest(session, ROOT, 'Vectors', 'pg');
    expect(req.title).toBe("Make 'Vectors' a job of 'pg'?");
    expect(req.taken).toEqual(['vectors']);
    expect(req.proposed).toBe('vectors-2');
    expect(req.notes).toEqual([]);
  });

  it('counts a single dropped arrow in the singular', () => {
    open(c({
      nodes: [{ id: 'box', type: 'data/database', ...at(0, 300) }, stack('pg', 0, 0)],
      edges: [{ from: { node: 'pg' }, to: { node: 'box' } }],
    }));
    expect(mergeRequest(session, ROOT, 'box', 'pg').notes).toEqual(["1 arrow between 'box' and 'pg' will be removed."]);
  });
});

describe('mergeAsk', () => {
  it('asks to merge, and the confirmed name makes the merge', () => {
    open(c({ nodes: [{ id: 'box', type: 'data/database', ...at(0, 300) }, stack('pg', 0, 0)] }));
    const ask = mergeAsk(session, ROOT, { boxId: 'box', stackId: 'pg' });
    if (!('request' in ask)) throw new Error('expected a request');
    expect(ask.request).toEqual(mergeRequest(session, ROOT, 'box', 'pg'));
    expect(ask.edit('orders')).toEqual({ kind: 'merge', boxId: 'box', stackId: 'pg', name: 'orders' });
  });

  it('asks nothing when the base owns the box or the stack: the refusal is shown instead', () => {
    open(c({
      nodes: [
        { id: 'mine', add: true, type: 'data/database', ...at(0, 300) },
        { id: 'mine-pg', add: true, type: 'test-stack/server', ...at(400, 0) },
      ],
    }), { extends: 'core' });
    session.base.setState({
      status: 'ready',
      baseName: 'core',
      canvases: new Map([[ROOT, c({ nodes: [stack('pg', 0, 0), { id: 'db', type: 'data/database', ...at(0, 600) }] })]]),
      version: 1,
    });
    const refused = (nodeId: string) => ({ refused: { ok: false, error: { code: 'BASE_NODE_JOBS', nodeId } } });
    expect(mergeAsk(session, ROOT, { boxId: 'mine', stackId: 'pg' })).toEqual(refused('pg'));
    expect(mergeAsk(session, ROOT, { boxId: 'db', stackId: 'mine-pg' })).toEqual(refused('db'));
    expect('request' in mergeAsk(session, ROOT, { boxId: 'mine', stackId: 'mine-pg' })).toBe(true);
  });
});
