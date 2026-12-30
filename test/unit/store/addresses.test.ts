import { describe, it, expect } from 'vitest';
import { stringify } from 'yaml';
import { selectionEvent } from '@/embed/events';
import { stepAddress } from '@/store/addresses';
import type { DiffStep } from '@/core/diff/steps';
import type { Canvas, Edge } from '@/types';
import { createTestSession, openInSession } from '../../helpers/session';

const y = (d: unknown) => stringify(d);
const svc = (id: string) => ({ id, type: 'compute/service' });
// orders (file svc-orders) holds api and a ref to payments; payments holds stripe.
const liveEdge = { from: { node: 'api', port: 'out' }, to: { node: '@payments/stripe' } };
const shop = {
  'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', nodes: [svc('web'), { id: 'orders', ref: 'svc-orders.yaml' }], edges: [] }),
  'archcanvas/svc-orders.yaml': y({ id: 'orders', type: 'compute/service', nodes: [svc('api'), { id: 'payments', ref: 'payments.yaml' }], edges: [liveEdge] }),
  'archcanvas/payments.yaml': y({ id: 'payments', type: 'compute/service', nodes: [svc('stripe')] }),
};

async function open() {
  const session = createTestSession();
  await openInSession(session, shop);
  return session;
}
const nodeStep = (canvasId: string, nodeId: string): DiffStep => ({ kind: 'node', canvasId, path: [], nodeId, status: 'added', subsystem: false, properties: [] });
const edgeStep = (canvasId: string, edge: Edge, status: 'added' | 'removed' = 'added'): DiffStep => ({ kind: 'edge', canvasId, path: [], edge, status, properties: [] });

describe('stepAddress', () => {
  it("gives a node step on a nested canvas its canvas's file name and the node id", async () => {
    const session = await open();
    expect(stepAddress(session, nodeStep('orders', 'events'))).toBe('svc-orders:events');
    expect(stepAddress(session, nodeStep('__root__', 'web'))).toBe('main:web');
  });

  it('gives a live edge step the address selectionEvent reports for the same edge', async () => {
    const session = await open();
    session.navigation.getState().diveIn('orders');
    session.canvas.getState().selectEdge(liveEdge);
    const reported = selectionEvent(session).edges[0];
    expect(reported).toBe('svc-orders:api#out→payments:stripe');
    expect(stepAddress(session, edgeStep('orders', liveEdge as Edge))).toBe(reported);
  });

  it("resolves a removed cross-scope edge's ends against the base canvases", async () => {
    const session = await open();
    // Only the base has these canvases: the live view has no `legacy` ref node at all.
    const base = new Map<string, Canvas>([
      ['orders', { nodes: [svc('api'), { id: 'legacy', ref: 'legacy.yaml' }], edges: [] } as unknown as Canvas],
      ['legacy', { nodes: [svc('db')], edges: [] } as unknown as Canvas],
    ]);
    session.diff.setState({ baseCanvases: base });
    const removed = { from: { node: 'api' }, to: { node: '@legacy/db' } } as Edge;
    expect(stepAddress(session, edgeStep('orders', removed, 'removed'))).toBe('svc-orders:api→legacy:db');
  });
});
