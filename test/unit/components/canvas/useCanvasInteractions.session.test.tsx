import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Session } from '@/session';
import { useCanvasInteractions } from '@/components/canvas/hooks/useCanvasInteractions';
import { createTestSession, openInSession, wrapperFor } from '../../../helpers/session';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';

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
