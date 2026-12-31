import { describe, it, expect, beforeEach } from 'vitest';
import { enablePatches } from 'immer';
import type { Canvas } from '@/types';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { jobDropAsk, moveRequest, panelSplitAsk, splitRequest } from '@/store/jobDrop';
import type { JobAsk } from '@/store/jobDialogStore';
import type { Session } from '@/session';
import { createTestSession } from '../../helpers/session';
import { stackRegistry } from '../../helpers/stackTypes';

enablePatches();

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.types.setState({ registry: stackRegistry() });
});

const ROOT = ROOT_CANVAS_KEY;
const c = (x: Record<string, unknown>) => x as unknown as Canvas;
const stack = (id: string, jobs: { type: string; name: string; displayName?: string }[], extra: Record<string, unknown> = {}) =>
  ({ id, type: 'test-stack/server', jobs, ...extra });
const DB = (name: string) => ({ type: 'data/database', name });
const VECTORS = (name: string) => ({ type: 'ai/vector-store', name });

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
}

/** An extending project: `base` is the base's root canvas, `patch` this project's. */
function openExtending(base: Canvas, patch: Canvas) {
  open(patch, { extends: 'core' });
  session.base.setState({ status: 'ready', baseName: 'core', canvases: new Map([[ROOT, base]]), version: 1 });
}

const asked = (ask: JobAsk | undefined) => {
  if (!ask || !('request' in ask)) throw new Error(`expected a request, got ${JSON.stringify(ask)}`);
  return ask;
};
const PANE = { kind: 'pane' } as const;
const onNode = (id: string) => ({ kind: 'node', id }) as const;
const drag = (nodeId: string, job: string) => ({ nodeId, job });

describe('moveRequest', () => {
  it('asks for the job name, with the replaced job and the arrows between the job and the target', () => {
    open(c({
      nodes: [
        stack('pg', [DB('database'), DB('orders')], { displayName: 'Postgres' }),
        stack('pg2', [DB('database')], { displayName: 'Other PG' }),
      ],
      edges: [
        { from: { node: 'pg', job: 'orders' }, to: { node: 'pg2' } },
        { from: { node: 'pg2' }, to: { node: 'pg', job: 'orders' } },
      ],
    }));
    expect(moveRequest(session, ROOT, 'pg', 'orders', 'pg2')).toEqual({
      kind: 'move',
      title: "Move job 'orders' to 'Other PG'?",
      nameLabel: 'Job name',
      proposed: 'orders',
      taken: [],
      notes: [
        "Replaces the unused job 'database'.",
        "2 arrows between job 'orders' and 'Other PG' will be removed.",
      ],
      confirmLabel: 'Move',
    });
  });

  it('proposes a name the target has free, names it by id, and counts one arrow in the singular', () => {
    open(c({
      nodes: [stack('pg', [DB('database'), VECTORS('vectors')]), stack('pg2', [{ ...DB('vectors'), displayName: 'kept' }])],
      edges: [{ from: { node: 'pg2' }, to: { node: 'pg', job: 'vectors' } }],
    }));
    const req = moveRequest(session, ROOT, 'pg', 'vectors', 'pg2');
    expect(req.title).toBe("Move job 'vectors' to 'pg2'?");
    expect(req.taken).toEqual(['vectors']);
    expect(req.proposed).toBe('vectors-2');
    expect(req.notes).toEqual(["1 arrow between job 'vectors' and 'pg2' will be removed."]);
  });
});

describe('splitRequest', () => {
  it("asks for the new box's id, kept clear of every id on the canvas", () => {
    open(c({
      nodes: [stack('pg', [DB('database'), VECTORS('vectors')]), { id: 'vectors', type: 'compute/service' }],
    }));
    expect(splitRequest(session, ROOT, 'pg', 'vectors')).toEqual({
      kind: 'split',
      title: "Make job 'vectors' its own node?",
      nameLabel: 'Node id',
      proposed: 'vectors-2',
      taken: ['pg', 'vectors'],
      notes: [],
      confirmLabel: 'Split',
    });
  });

  it('names each zone that lists the node, in canvas order, as the zones the box will join', () => {
    open(c({
      nodes: [
        { id: 'vpc', type: 'zone/network', displayName: 'VPC', contains: ['pg', 'team'] },
        { id: 'elsewhere', type: 'zone/network', contains: ['svc'] },
        { id: 'team', type: 'zone/cluster', contains: ['svc', 'pg'] },
        stack('pg', [DB('database'), VECTORS('vectors')]),
        { id: 'svc', type: 'compute/service' },
      ],
    }));
    expect(splitRequest(session, ROOT, 'pg', 'vectors').notes).toEqual(["Joins zone 'VPC'.", "Joins zone 'team'."]);
  });
});

describe('jobDropAsk', () => {
  const CANVAS = c({
    nodes: [
      stack('pg', [DB('database'), VECTORS('vectors')]),
      stack('pg2', [DB('database')]),
      { id: 'svc', type: 'compute/service' },
    ],
    edges: [{ from: { node: 'svc' }, to: { node: 'pg', job: 'vectors' } }],
  });

  it('over another node that can do the job, asks to move it there', () => {
    open(CANVAS);
    const ask = asked(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('pg2'), { x: 0, y: 0 }));
    expect(ask.request).toEqual(moveRequest(session, ROOT, 'pg', 'vectors', 'pg2'));
    expect(ask.edit('embeddings')).toEqual({ kind: 'move', fromId: 'pg', job: 'vectors', toId: 'pg2', name: 'embeddings' });
  });

  it('over the empty canvas, asks to split the job off into a box where it was let go', () => {
    open(CANVAS);
    const ask = asked(jobDropAsk(session, ROOT, drag('pg', 'vectors'), PANE, { x: 40, y: 60 }));
    expect(ask.request.notes).toEqual(['Outside all zones.']);
    const edit = ask.edit('embeddings');
    expect(edit).toEqual({ kind: 'split', nodeId: 'pg', job: 'vectors', newId: 'embeddings', zoneId: null, position: { x: 40, y: 60 } });

    expect(session.graph.getState().editJobs(ROOT, edit).ok).toBe(true);
    const box = session.file.getState().getCanvas(ROOT)!.data.nodes!.find((n) => n.id === 'embeddings');
    expect(box).toMatchObject({ type: 'ai/vector-store', position: { x: 40, y: 60 } });
  });

  it('previews and joins the zone at the release point, including an empty frame', () => {
    open(c({ nodes: [
      stack('pg', [DB('db')], { position: { x: 0, y: 0 } }),
      { id: 'source', type: 'zone/network', contains: ['pg'] },
      { id: 'dest', type: 'zone/network', position: { x: 400, y: 100 } },
    ] }));
    const ask = asked(jobDropAsk(session, ROOT, drag('pg', 'db'), PANE, { x: 630, y: 120 }));
    expect(ask.request.notes).toEqual(["Joins zone 'dest'."]);
    expect(session.graph.getState().editJobs(ROOT, ask.edit('db')).ok).toBe(true);
    expect(session.file.getState().getCanvas(ROOT)!.data.nodes).toMatchObject([
      { id: 'pg' }, { id: 'source', contains: ['pg'] }, { id: 'dest', contains: ['db'] }, { id: 'db' },
    ]);
  });

  it('a panel split keeps the zone and skips a spot occupied by a sibling', () => {
    open(c({ nodes: [
      stack('pg', [DB('db')], { position: { x: 0, y: 100 } }),
      { id: 'zone', type: 'zone/network', contains: ['pg', 'sibling'] },
      { id: 'sibling', type: 'compute/service', position: { x: 150, y: 100 } },
    ] }));
    const ask = asked(panelSplitAsk(session, ROOT, 'pg', 'db'));
    expect(ask.request.notes).toEqual(["Joins zone 'zone'."]);
    expect(ask.edit('db')).toMatchObject({ zoneId: 'zone', position: { x: 302, y: 100 } });
  });

  it('a split into an inherited zone appends the new node without replacing base membership', () => {
    const base = c({ nodes: [
      { id: 'zone', type: 'zone/network', contains: ['svc'] },
      { id: 'svc', type: 'compute/service', position: { x: 100, y: 100 } },
    ] });
    openExtending(base, c({ nodes: [{ ...stack('mine', [DB('db')]), add: true }] }));
    const ask = asked(jobDropAsk(session, ROOT, drag('mine', 'db'), PANE, { x: 95, y: 100 }));
    expect(ask.request.notes).toEqual(["Joins zone 'zone'."]);
    expect(session.graph.getState().editJobs(ROOT, ask.edit('db')).ok).toBe(true);
    expect(session.file.getState().getCanvas(ROOT)!.data.nodes).toContainEqual({ id: 'zone', contains: { append: ['db'] } });
    expect(base.nodes![0].contains).toEqual(['svc']);
  });

  it('does nothing over its own node, over a node that cannot do the job, or for a job the node no longer has', () => {
    open(CANVAS);
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('pg'), { x: 0, y: 0 })).toBeUndefined();
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('svc'), { x: 0, y: 0 })).toBeUndefined();
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('gone'), { x: 0, y: 0 })).toBeUndefined();
    expect(jobDropAsk(session, ROOT, drag('pg', 'cache'), PANE, { x: 0, y: 0 })).toBeUndefined();
    expect(jobDropAsk(session, ROOT, drag('gone', 'vectors'), PANE, { x: 0, y: 0 })).toBeUndefined();
  });

  it('does nothing before the types are loaded, or in a view-only project', () => {
    open(CANVAS);
    session.types.setState({ registry: null });
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('pg2'), { x: 0, y: 0 })).toBeUndefined();
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), PANE, { x: 0, y: 0 })).toBeUndefined();
    session.types.setState({ registry: stackRegistry() });
    session.file.setState({ source: { capabilities: { write: false } } as never });
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('pg2'), { x: 0, y: 0 })).toBeUndefined();
    expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), PANE, { x: 0, y: 0 })).toBeUndefined();
  });

  describe('in an extending project', () => {
    const BASE = c({ nodes: [stack('pg', [DB('database'), VECTORS('vectors')], { position: { x: 0, y: 0 } })] });
    const refused = (nodeId: string): JobAsk => ({ refused: { ok: false, error: { code: 'BASE_NODE_JOBS', nodeId } } });

    beforeEach(() => {
      openExtending(BASE, c({
        nodes: [
          { ...stack('mine', [DB('database'), VECTORS('embeddings')]), add: true },
          { ...stack('mine2', [DB('database')]), add: true },
        ],
      }));
    });

    it("asks nothing when the base owns the job's node or the target: the refusal is shown instead", () => {
      expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), onNode('mine2'), { x: 0, y: 0 })).toEqual(refused('pg'));
      expect(jobDropAsk(session, ROOT, drag('mine', 'embeddings'), onNode('pg'), { x: 0, y: 0 })).toEqual(refused('pg'));
      expect(jobDropAsk(session, ROOT, drag('pg', 'vectors'), PANE, { x: 0, y: 0 })).toEqual(refused('pg'));
    });

    it('asks as usual between nodes this project added', () => {
      const ask = asked(jobDropAsk(session, ROOT, drag('mine', 'embeddings'), onNode('mine2'), { x: 0, y: 0 }));
      expect(ask.request.kind).toBe('move');
      expect(asked(jobDropAsk(session, ROOT, drag('mine', 'embeddings'), PANE, { x: 0, y: 0 })).request.kind).toBe('split');
    });
  });
});
