import { describe, it, expect, vi } from 'vitest';
import { stringify } from 'yaml';
import { canvasIdOfName, canvasNameOfId, navigateEvent, selectionEvent } from '@/embed/events';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { viewOf } from '@/store/combinedCanvas';
import { edgeKeyOf } from '@/types/edgeKey';
import { createTestSession, openInSession } from '../../helpers/session';

const y = (d: unknown) => stringify(d);
const M = 'archcanvas/main.yaml';
const svc = (id: string) => ({ id, type: 'compute/service' });
const withPort = { from: { node: 'web', port: 'out' }, to: { node: 'gw' } };
const plain = { from: { node: 'gw' }, to: { node: 'web' } };

/** Three levels. `orders` lives in a file named for another word, so its name and its id differ. */
const shop = {
  [M]: y({ apiVersion: 'archcanvas/v1', nodes: [svc('web'), svc('gw'), { id: 'orders', ref: 'svc-orders.yaml' }], edges: [withPort, plain] }),
  'archcanvas/svc-orders.yaml': y({ id: 'orders', type: 'compute/service', nodes: [svc('api'), { id: 'payments', ref: 'payments.yaml' }] }),
  'archcanvas/payments.yaml': y({ id: 'payments', type: 'compute/service', nodes: [svc('stripe')] }),
};

async function openShop() {
  const session = createTestSession();
  await openInSession(session, shop);
  return session;
}

describe('canvas names', () => {
  it('names a canvas by its file, the root as main, and maps each name back to its id', async () => {
    const session = await openShop();
    expect(canvasNameOfId(session, ROOT_CANVAS_KEY)).toBe('main');
    expect(canvasNameOfId(session, 'orders')).toBe('svc-orders');
    expect(canvasNameOfId(session, 'payments')).toBe('payments');
    expect(canvasIdOfName(session, 'main')).toBe(ROOT_CANVAS_KEY);
    expect(canvasIdOfName(session, 'svc-orders')).toBe('orders');
    expect(canvasIdOfName(session, 'payments')).toBe('payments');
    // A canvas id is not its name.
    expect(canvasIdOfName(session, 'orders')).toBeUndefined();
    expect(canvasIdOfName(session, 'nope')).toBeUndefined();
  });

  it('a canvas only the base has is named by the file its ref node opens, as the CLI names it', async () => {
    const opener = vi.fn(async () => {
      const core = new InMemoryFileSystem('core');
      core.seed({
        [M]: y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [svc('api'), { id: 'orders', ref: 'orders-service.yaml' }] }),
        'archcanvas/orders-service.yaml': y({ id: 'orders', type: 'compute/service', nodes: [svc('checkout')] }),
      });
      return core;
    });
    const session = createTestSession({ openBase: opener });
    await openInSession(session, {
      [M]: y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ ...svc('own'), add: true }] }),
    });
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    expect(session.file.getState().project!.canvases.has('orders')).toBe(false);
    expect(viewOf(session, 'orders')?.nodes?.map((n) => n.id)).toEqual(['checkout']);

    expect(canvasNameOfId(session, 'orders')).toBe('orders-service');
    expect(canvasIdOfName(session, 'orders-service')).toBe('orders');
    expect(canvasIdOfName(session, 'orders')).toBeUndefined();
    expect(canvasIdOfName(session, 'main')).toBe(ROOT_CANVAS_KEY);

    session.navigation.getState().diveIn('orders');
    expect(navigateEvent(session)).toEqual({ type: 'navigate', canvas: 'orders-service', path: ['main', 'orders-service'] });
    session.canvas.getState().selectNodes(['checkout']);
    expect(selectionEvent(session).nodes).toEqual(['orders-service:checkout']);
    // A canvas no ref node opens keeps its id.
    expect(canvasNameOfId(session, 'ghost')).toBe('ghost');
  });

  it('nothing resolves before a project is open', () => {
    const session = createTestSession();
    expect(canvasIdOfName(session, 'main')).toBeUndefined();
    expect(canvasNameOfId(session, ROOT_CANVAS_KEY)).toBe('main');
  });
});

describe('navigateEvent', () => {
  it('names the canvas shown and the path down to it, by canvas name', async () => {
    const session = await openShop();
    expect(navigateEvent(session)).toEqual({ type: 'navigate', canvas: 'main', path: ['main'] });

    session.navigation.getState().diveIn('orders');
    session.navigation.getState().diveIn('payments');
    expect(navigateEvent(session)).toEqual({ type: 'navigate', canvas: 'payments', path: ['main', 'svc-orders', 'payments'] });
  });
});

describe('selectionEvent', () => {
  it('gives nodes as addresses in the store\'s order, and edges by their endpoints\' addresses and ports', async () => {
    const session = await openShop();
    const canvas = () => session.canvas.getState();
    expect(selectionEvent(session)).toEqual({ type: 'selection', nodes: [], edges: [] });

    canvas().selectNodes(['gw', 'web']);
    expect(selectionEvent(session)).toEqual({ type: 'selection', nodes: ['main:gw', 'main:web'], edges: [] });

    canvas().selectEdge(withPort);
    expect(selectionEvent(session)).toEqual({ type: 'selection', nodes: [], edges: ['main:web#out→main:gw'] });
    expect(selectionEvent(session).edges).toEqual([edgeKeyOf('main:web', 'out', 'main:gw', undefined)]);

    canvas().selectEdge(plain);
    expect(selectionEvent(session).edges).toEqual(['main:gw→main:web']);

    session.navigation.getState().diveIn('orders');
    canvas().selectNodes(['api']);
    expect(selectionEvent(session)).toEqual({ type: 'selection', nodes: ['svc-orders:api'], edges: [] });
  });

  it('drops a selected edge key the shown canvas has no edge for', async () => {
    const session = await openShop();
    const shown = edgeKeyOf('gw', undefined, 'web', undefined);
    session.canvas.setState({ selectedEdgeKeys: new Set([edgeKeyOf('web', undefined, 'nope', undefined), shown]) });
    expect(selectionEvent(session).edges).toEqual(['main:gw→main:web']);
  });
});
