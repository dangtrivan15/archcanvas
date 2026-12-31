import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Session } from '@/session';
import { useCanvasInteractions } from '@/components/canvas/hooks/useCanvasInteractions';
import { createTestSession, openInSession, wrapperFor } from '../../../helpers/session';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import type { NodeJob } from '@/types';
import type { NodeDef } from '@/types/nodeDefSchema';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { validateEdge } from '@/core/graph/validation';
import { STACK_TYPE } from '../../../helpers/stackTypes';

const select = (s: Session, ...ids: string[]) =>
  s.canvas.setState({ selectedNodeIds: new Set(ids), selectedEdgeKeys: new Set() });

describe('useCanvasInteractions acts on the session in context', () => {
  it('a pane click clears the provider session selection, not the other one', () => {
    const a = createTestSession();
    const b = createTestSession();
    select(a, 'x');
    select(b, 'y');

    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(b) });
    result.current.onPaneClick();

    expect(b.canvas.getState().selectedNodeIds.size).toBe(0);
    expect([...a.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('selecting a node by click goes to the provider session', () => {
    const a = createTestSession();
    const b = createTestSession();
    select(a, 'x');
    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(b) });
    result.current.onNodeClick({ shiftKey: false, metaKey: false, ctrlKey: false } as React.MouseEvent, { id: 'n', position: { x: 0, y: 0 }, data: {} } as never);
    expect([...b.canvas.getState().selectedNodeIds]).toEqual(['n']);
    expect([...a.canvas.getState().selectedNodeIds]).toEqual(['x']);
  });

  it('the same callback acts on the new session after the provider swaps it', () => {
    const b = createTestSession();
    const c = createTestSession();
    select(b, 'y');
    select(c, 'z');
    let current = b;
    const { result, rerender } = renderHook(() => useCanvasInteractions(), {
      wrapper: ({ children }) => wrapperFor(current)({ children }),
    });
    current = c;
    rerender();
    result.current.onPaneClick();

    expect(c.canvas.getState().selectedNodeIds.size).toBe(0);
    expect([...b.canvas.getState().selectedNodeIds]).toEqual(['y']);
  });
});

describe('onConnect saves the job of the handle, and no port', () => {
  const jobs = [{ type: 'data/database', name: 'primary' }, { type: 'ai/vector-store', name: 'embeddings' }];
  async function setup() {
    const session = createTestSession();
    await openInSession(session, {
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'P' },
        nodes: [{ id: 'svc', type: 'compute/service', jobs }, { id: 'pg', type: 'compute/service', jobs }],
      },
    });
    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(session) });
    const edges = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.edges;
    return { session, result, edges };
  }

  it('onConnect saves the job of the handle it lands on, and no port', async () => {
    const { result, edges } = await setup();
    result.current.onConnect({ source: 'svc', sourceHandle: null, target: 'pg', targetHandle: 'job:embeddings#query-in' });
    expect(edges()).toEqual([{ from: { node: 'svc' }, to: { node: 'pg', job: 'embeddings' } }]);
  });

  it('onConnect from a job\'s handle saves the job on the from end', async () => {
    const { result, edges } = await setup();
    result.current.onConnect({ source: 'svc', sourceHandle: 'job:primary:out', target: 'pg', targetHandle: 'target' });
    expect(edges()).toEqual([{ from: { node: 'svc', job: 'primary' }, to: { node: 'pg' } }]);
  });
});

describe("onConnect from a type's own port on a node with several jobs saves the port", () => {
  const TWO = [{ type: 'data/database', name: 'database' }, { type: 'ai/vector-store', name: 'vectors' }];
  // A type whose own ports are literally named like job handles: they are still its own.
  const TRICKY: NodeDef = {
    ...STACK_TYPE,
    metadata: { ...STACK_TYPE.metadata, name: 'tricky' },
    spec: {
      ...STACK_TYPE.spec,
      ports: [
        { name: 'job:database:out', direction: 'outbound', protocol: ['HTTPS'] },
        { name: 'job:vectors:in', direction: 'inbound', protocol: ['HTTPS'] },
      ],
    },
  };
  async function setup(pgJobs: NodeJob[], type = 'test-stack/server') {
    const session = createTestSession();
    const { registry } = createRegistry(loadBuiltins(), new Map([['test-stack/server', STACK_TYPE], ['test-stack/tricky', TRICKY]]));
    await openInSession(session, {
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'P' },
        nodes: [{ id: 'pg', type, jobs: pgJobs }, { id: 'svc', type: 'compute/service' }],
      },
    });
    // Opening loads the project's own types; these stand in for them.
    session.types.setState({ registry });
    const { result } = renderHook(() => useCanvasInteractions(), { wrapper: wrapperFor(session) });
    const canvas = () => session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    return { result, canvas, registry };
  }

  it('from backup-out on a two-job node, the from end is the port and no job, with no job-missing warning', async () => {
    const { result, canvas, registry } = await setup(TWO);
    result.current.onConnect({ source: 'pg', sourceHandle: 'backup-out', target: 'svc', targetHandle: 'http-in' });
    expect(canvas().edges).toEqual([{ from: { node: 'pg', port: 'backup-out' }, to: { node: 'svc' } }]);
    expect(validateEdge(canvas().edges![0], canvas(), registry)).toEqual([]);
  });

  it('a stack with one job or none still saves its own port', async () => {
    for (const jobs of [[TWO[0]], []]) {
      const { result, canvas } = await setup(jobs);
      result.current.onConnect({ source: 'pg', sourceHandle: 'backup-out', target: 'svc', targetHandle: 'http-in' });
      expect(canvas().edges).toEqual([{ from: { node: 'pg', port: 'backup-out' }, to: { node: 'svc' } }]);
    }
  });

  it("an own port named like a job's handle is the type's own, on either end", async () => {
    const { result, canvas } = await setup(TWO, 'test-stack/tricky');
    result.current.onConnect({ source: 'pg', sourceHandle: 'job:database:out', target: 'svc', targetHandle: 'http-in' });
    result.current.onConnect({ source: 'svc', sourceHandle: 'http-out', target: 'pg', targetHandle: 'job:vectors:in' });
    expect(canvas().edges).toEqual([
      { from: { node: 'pg', port: 'job:database:out' }, to: { node: 'svc' } },
      { from: { node: 'svc' }, to: { node: 'pg', port: 'job:vectors:in' } },
    ]);
  });

  it("a band's dot on the same node still saves its job, and no port", async () => {
    const { result, canvas } = await setup(TWO);
    result.current.onConnect({ source: 'pg', sourceHandle: 'job:database#replication-out', target: 'svc', targetHandle: 'http-in' });
    expect(canvas().edges).toEqual([{ from: { node: 'pg', job: 'database' }, to: { node: 'svc' } }]);
  });
});
