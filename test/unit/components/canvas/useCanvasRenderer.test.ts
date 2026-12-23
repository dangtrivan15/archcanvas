import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';

type Pos = { x: number; y: number };
const pendingRuns: Array<{ input: { canvas: { nodes?: Array<{ id: string }> } }; resolve: (m: Map<string, Pos>) => void }> = [];

vi.mock('@/core/layout/placement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/layout/placement')>();
  return {
    ...actual,
    placeUnpositioned: vi.fn(
      (input: never) => new Promise<Map<string, Pos>>((resolve) => pendingRuns.push({ input, resolve })),
    ),
  };
});
import { commitMoves } from '@/store/frameWrites';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { createRegistry } from '@/core/registry/core';
import { loadBuiltins } from '@/core/registry/loader';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { placementKey, type PlacementInput } from '@/core/layout/placement';
import { useCanvasRenderer } from '@/components/canvas/hooks/useCanvasRenderer';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, wrapperFor } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function yamlOf(data: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas(data as any);
}

async function seedAndOpen(
  files: Record<string, Record<string, unknown>>,
): Promise<void> {
  const fs = new InMemoryFileSystem();
  const seeded: Record<string, string> = {};
  for (const [path, data] of Object.entries(files)) {
    seeded[path] = yamlOf(data);
  }
  fs.seed(seeded);
  await session.file.getState().openProject(memorySource(fs));
}

describe('useCanvasRenderer', () => {
  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map() });
    // Reset fileStore
    session.file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
    });
    // Initialize registryStore (loads builtins)
    await session.types.getState().initialize();
  });

  it('returns empty arrays when fileStore has no project', () => {
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes).toEqual([]);
    expect(result.current.edges).toEqual([]);
  });

  it('returns correct nodes when canvas has nodes', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'api', type: 'compute/service', position: { x: 10, y: 20 } },
          { id: 'db', type: 'data/database', position: { x: 50, y: 60 } },
        ],
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const { nodes } = result.current;

    expect(nodes).toHaveLength(2);

    const apiNode = nodes.find((n) => n.id === 'api');
    expect(apiNode).toBeDefined();
    expect(apiNode?.position).toEqual({ x: 10, y: 20 });
    expect(apiNode?.type).toBe('archNode');

    const dbNode = nodes.find((n) => n.id === 'db');
    expect(dbNode).toBeDefined();
    expect(dbNode?.position).toEqual({ x: 50, y: 60 });
  });

  it('resolves NodeDef for InlineNode type', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'api', type: 'compute/service', position: { x: 0, y: 0 } },
        ],
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const node = result.current.nodes[0];

    expect(node.data.nodeDef).toBeDefined();
    expect(node.data.nodeDef?.metadata.namespace).toBe('compute');
    expect(node.data.nodeDef?.metadata.name).toBe('service');
  });

  it('returns undefined nodeDef for unknown type', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'mystery', type: 'unknown/thing', position: { x: 0, y: 0 } },
        ],
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const node = result.current.nodes[0];

    expect(node.data.nodeDef).toBeUndefined();
  });

  it("maps nodes again when the registry is rebuilt with the project's own types", async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [{ id: 'q', type: 'local/queue', position: { x: 0, y: 0 } }],
      },
    });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes[0].data.nodeDef).toBeUndefined();

    // What the registry store does once the project's NodeDefs have loaded (or reloaded).
    const builtins = loadBuiltins();
    const mq = builtins.get('messaging/message-queue')!;
    const queue = { ...mq, metadata: { ...mq.metadata, namespace: 'local', name: 'queue' } };
    act(() => {
      session.types.setState({ registry: createRegistry(builtins, new Map([['local/queue', queue]])).registry });
    });

    expect(result.current.nodes[0].data.nodeDef?.metadata.shape).toBe('pipe');
  });

  it('keeps the node array as it was when the selection changes', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [{ id: 'api', type: 'compute/service', position: { x: 0, y: 0 } }],
      },
    });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const first = result.current.nodes;

    act(() => session.canvas.getState().selectNodes(['api']));

    expect(result.current.nodes).toBe(first);
  });

  it('sets isRef=true for RefNodes, isRef=false for InlineNodes', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'inline-node', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'ref-node', ref: 'some-subsystem', position: { x: 0, y: 0 } },
        ],
      },
      'archcanvas/some-subsystem.yaml': {
        id: 'some-subsystem',
        type: 'compute/service',
        displayName: 'Some Subsystem',
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const { nodes } = result.current;

    const inlineNode = nodes.find((n) => n.id === 'inline-node');
    const refNode = nodes.find((n) => n.id === 'ref-node');

    expect(inlineNode?.data.isRef).toBe(false);
    expect(refNode?.data.isRef).toBe(true);
  });

  it('maps edge protocols to correct style categories', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'a', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'b', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'c', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'd', type: 'compute/service', position: { x: 0, y: 0 } },
        ],
        edges: [
          { from: { node: 'a' }, to: { node: 'b' }, protocol: 'HTTP' },
          { from: { node: 'b' }, to: { node: 'c' }, protocol: 'Kafka' },
          { from: { node: 'c' }, to: { node: 'd' }, protocol: 'gRPC' },
        ],
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const { edges } = result.current;

    const httpEdge = edges.find((e) => e.id === 'a→b');
    const kafkaEdge = edges.find((e) => e.id === 'b→c');
    const grpcEdge = edges.find((e) => e.id === 'c→d');

    expect(httpEdge?.data?.styleCategory).toBe('sync');
    expect(kafkaEdge?.data?.styleCategory).toBe('async');
    expect(grpcEdge?.data?.styleCategory).toBe('sync');
  });

  it('unmapped protocols get "default" category', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'x', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'y', type: 'compute/service', position: { x: 0, y: 0 } },
        ],
        edges: [
          { from: { node: 'x' }, to: { node: 'y' }, protocol: 'WebSocket' },
        ],
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const { edges } = result.current;

    expect(edges[0].data?.styleCategory).toBe('default');
  });

  it('edges with no protocol get "default" category', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'x', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'y', type: 'compute/service', position: { x: 0, y: 0 } },
        ],
        edges: [
          { from: { node: 'x' }, to: { node: 'y' } },
        ],
      },
    });

    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const { edges } = result.current;

    expect(edges[0].data?.styleCategory).toBe('default');
  });
});

describe('useCanvasRenderer placement', () => {
  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map() });
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await session.types.getState().initialize();
  });

  it('hides positionless nodes until placement resolves, then draws them at placed positions', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'a', type: 'compute/service' },
          { id: 'b', type: 'compute/service' },
        ],
        edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
      },
    });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes).toEqual([]);
    expect(result.current.edges).toEqual([]);
    expect(result.current.placementPending).toBe(true);

    await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
    await act(async () => {
      pendingRuns[0].resolve(new Map([['a', { x: 10, y: 20 }], ['b', { x: 30, y: 40 }]]));
    });
    await vi.waitFor(() => expect(result.current.nodes).toHaveLength(2));
    expect(result.current.nodes.find((n) => n.id === 'a')?.position).toEqual({ x: 10, y: 20 });
    expect(result.current.edges).toHaveLength(1);
    expect(result.current.placementPending).toBe(false);
    expect(result.current.autoPlacedCount).toBe(2);
    await vi.waitFor(() =>
      expect(session.placement.getState().displayed.get(session.navigation.getState().currentCanvasId)?.size).toBe(2),
    );
  });

  it('a fully positioned canvas renders every node immediately with no pending state', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'a', type: 'compute/service', position: { x: 1, y: 2 } },
          { id: 'b', type: 'compute/service', position: { x: 3, y: 4 } },
        ],
      },
    });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes).toHaveLength(2);
    expect(result.current.placementPending).toBe(false);
    expect(result.current.autoPlacedCount).toBe(0);
    expect(pendingRuns.length).toBe(0);
  });

  it('a canvas reloaded mid-placement shows the newer result', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [{ id: 'a', type: 'compute/service' }],
      },
    });
    const canvasId = session.navigation.getState().currentCanvasId;
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    await vi.waitFor(() => expect(pendingRuns.length).toBe(1));

    act(() => {
      const c = session.file.getState().getCanvas(canvasId)!;
      session.file.getState().updateCanvasData(canvasId, {
        ...c.data,
        nodes: [...(c.data.nodes ?? []), { id: 'z', type: 'compute/service' }],
      });
    });
    await vi.waitFor(() => expect(pendingRuns.length).toBe(2));

    await act(async () => {
      pendingRuns[1].resolve(new Map([['a', { x: 1, y: 1 }], ['z', { x: 2, y: 2 }]]));
    });
    await act(async () => {
      pendingRuns[0].resolve(new Map([['a', { x: 99, y: 99 }]]));
    });
    await vi.waitFor(() => expect(result.current.nodes).toHaveLength(2));
    expect(result.current.nodes.find((n) => n.id === 'a')?.position).toEqual({ x: 1, y: 1 });
    expect(result.current.placementPending).toBe(false);
  });

  it('pinning then undoing draws the earlier positions at once without placing again', async () => {
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [
          { id: 'a', type: 'compute/service' },
          { id: 'b', type: 'compute/service' },
        ],
        edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
      },
    });
    const canvasId = session.navigation.getState().currentCanvasId;
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
    await act(async () => {
      pendingRuns[0].resolve(new Map([['a', { x: 10, y: 20 }], ['b', { x: 30, y: 40 }]]));
    });
    await vi.waitFor(() => expect(result.current.autoPlacedCount).toBe(2));
    await vi.waitFor(() => expect(session.placement.getState().displayed.get(canvasId)?.size).toBe(2));

    act(() => {
      session.graph.getState().updateNodePosition(canvasId, 'a', { x: 5, y: 5 });
    });
    expect(result.current.autoPlacedCount).toBe(0);

    act(() => {
      session.history.getState().undo();
    });
    expect(result.current.nodes).toHaveLength(2);
    expect(result.current.edges).toHaveLength(1);
    expect(result.current.nodes.find((n) => n.id === 'a')?.position).toEqual({ x: 10, y: 20 });
    expect(result.current.nodes.find((n) => n.id === 'b')?.position).toEqual({ x: 30, y: 40 });
    expect(result.current.placementPending).toBe(false);
    expect(pendingRuns.length).toBe(1);
  });

  describe('first entry to a canvas', () => {
    const ROOT = { id: '__root__', displayName: 'Root' } as never;
    const enter = (canvasId: string, parentEdges: unknown[]) =>
      session.navigation.setState({
        currentCanvasId: canvasId,
        breadcrumb: [ROOT, { canvasId, displayName: canvasId }] as never,
        parentEdges: parentEdges as never,
      });
    afterEach(() => {
      session.navigation.setState({ currentCanvasId: '__root__', breadcrumb: [ROOT], parentEdges: [] });
    });

    const child = {
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Test' },
        nodes: [{ id: 'svc', ref: 'svc.yaml', position: { x: 0, y: 0 } }, { id: 'api', type: 'compute/service', position: { x: 9, y: 9 } }],
      },
      'archcanvas/svc.yaml': {
        id: 'svc',
        type: 'compute/service',
        nodes: [{ id: 'a', type: 'compute/service' }, { id: 'b', type: 'compute/service' }],
        edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
      },
    };
    const inherited = [{ from: { node: 'api' }, to: { node: '@svc/a' } }];

    it('a child canvas with inherited edges draws nothing until placement resolves, then everything', async () => {
      await seedAndOpen(child);
      enter('svc', inherited);
      const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
      expect(result.current.nodes).toEqual([]);
      expect(result.current.edges).toEqual([]);
      expect(result.current.placementPending).toBe(true);

      await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
      await act(async () => {
        pendingRuns[0].resolve(new Map([['a', { x: 1, y: 1 }], ['b', { x: 2, y: 2 }], ['__ghost__@api', { x: 0, y: 0 }]]));
      });
      await vi.waitFor(() => expect(result.current.nodes).toHaveLength(3));
      expect(result.current.edges).toHaveLength(2);
      expect(result.current.placementPending).toBe(false);
    });

    it('a mixed canvas draws nothing on first entry until placement resolves', async () => {
      await seedAndOpen({
        'archcanvas/main.yaml': {
          apiVersion: 'archcanvas/v1',
          project: { name: 'Test' },
          nodes: [
            { id: 'p', type: 'compute/service', position: { x: 5, y: 5 } },
            { id: 'a', type: 'compute/service' },
          ],
        },
      });
      const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
      expect(result.current.nodes).toEqual([]);
      await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
      await act(async () => {
        pendingRuns[0].resolve(new Map([['a', { x: 1, y: 1 }]]));
      });
      await vi.waitFor(() => expect(result.current.nodes).toHaveLength(2));
    });

    it('an inherited edge to a node hidden by re-placement is not drawn', async () => {
      await seedAndOpen(child);
      enter('svc', [...inherited, { from: { node: 'api' }, to: { node: '@svc/y' } }]);
      const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
      await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
      await act(async () => {
        pendingRuns[0].resolve(new Map([['a', { x: 1, y: 1 }], ['b', { x: 2, y: 2 }]]));
      });
      await vi.waitFor(() => expect(result.current.placementPending).toBe(false));

      act(() => {
        const c = session.file.getState().getCanvas('svc')!;
        session.file.getState().updateCanvasData('svc', {
          ...c.data,
          nodes: [...(c.data.nodes ?? []), { id: 'y', type: 'compute/service' }],
        });
      });
      await vi.waitFor(() => expect(pendingRuns.length).toBe(2));
      expect(result.current.placementPending).toBe(true);
      const ids = result.current.edges.map((e) => e.target + '|' + e.source);
      expect(ids.some((i) => i.includes('y'))).toBe(false);
      expect(result.current.nodes.some((n) => n.id === 'a')).toBe(true);
    });
  });
});

describe('useCanvasRenderer: a project that extends another', () => {
  const pos = (x: number) => ({ x, y: x });
  const baseRoot = {
    nodes: [
      { id: 'api', type: 'compute/service', displayName: 'API', position: pos(1) },
      { id: 'db', type: 'data/database', position: pos(2) },
      { id: 'q', type: 'messaging/message-queue', position: pos(3) },
    ],
    edges: [{ from: { node: 'api' }, to: { node: 'db' } }],
  };

  function open(patch: Record<string, unknown>, extendsName: string | null = 'core') {
    const loaded = { filePath: 'archcanvas/main.yaml', data: patch };
    session.file.setState({
      project: {
        root: loaded,
        canvases: new Map([['__root__', loaded]]),
        byFile: new Map([['archcanvas/main.yaml', loaded]]),
        errors: [],
        extends: extendsName ?? undefined,
      } as never,
    });
  }
  const baseReady = () =>
    session.base.setState({
      status: 'ready',
      baseName: 'core',
      version: 1,
      canvases: new Map([['__root__', baseRoot as never]]),
    });

  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map() });
    session.navigation.setState({ currentCanvasId: '__root__', breadcrumb: [{ canvasId: '__root__', displayName: 'Root' }], parentCanvasId: null, parentEdges: [] });
    session.diff.setState({ enabled: false, canvasDiffs: new Map(), baseCanvases: new Map() });
    session.base.getState().reset();
    await session.types.getState().initialize();
  });

  it('an extending canvas renders combined nodes with base types', () => {
    open({ nodes: [{ id: 'api', displayName: 'Gateway' }, { id: 'cache', add: true, type: 'data/cache', position: pos(9) }] });
    baseReady();
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.map((n) => n.id).sort()).toEqual(['api', 'cache', 'db', 'q']);
    const api = result.current.nodes.find((n) => n.id === 'api')!;
    expect(api.data.nodeDef?.metadata.name).toBeTruthy();
    expect(api.data.node).toMatchObject({ type: 'compute/service', displayName: 'Gateway' });
    expect(result.current.edges).toHaveLength(1);
    expect(result.current.nodes.find((n) => n.id === 'cache')!.data.diffStatus).toBe('added');
  });

  it('an enriched node gets diffStatus modified', () => {
    open({ nodes: [{ id: 'api', displayName: 'Gateway' }] });
    baseReady();
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.find((n) => n.id === 'api')!.data.diffStatus).toBe('modified');
    expect(result.current.nodes.find((n) => n.id === 'db')!.data.diffStatus).toBeUndefined();
  });

  it('a removed base node renders as a ghost unless its id is present', () => {
    open({ nodes: [{ id: 'q', remove: true }] });
    baseReady();
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const q = result.current.nodes.filter((n) => n.id === 'q');
    expect(q).toHaveLength(1);
    expect(q[0].data.diffStatus).toBe('removed');
    expect(q[0].selectable).toBe(false);
  });

  it('never draws a ghost with the id of a node on the combined canvas', () => {
    // The working copy dropped the patch entry that HEAD had, so the overlay calls `api` removed
    // while the combined canvas still shows the base's `api`.
    open({ nodes: [] });
    baseReady();
    const head = { nodes: [{ id: 'api', type: 'compute/service', displayName: 'X' }], edges: [{ from: { node: 'api' }, to: { node: 'db' } }] };
    const diff = {
      canvasId: '__root__',
      nodes: new Map([['api', { nodeId: 'api', status: 'removed', properties: [] }]]),
      edges: new Map([['api:→db:', { edgeKey: 'api:→db:', status: 'removed', properties: [] }]]),
      summary: {},
    };
    session.diff.setState({
      enabled: true,
      canvasDiffs: new Map([['__root__', diff as never]]),
      baseCanvases: new Map([['__root__', head as never]]),
    });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.filter((n) => n.id === 'api')).toHaveLength(1);
    expect(result.current.edges.filter((e) => e.id.startsWith('diff-removed-'))).toHaveLength(0);
  });

  it('the git overlay replaces the marks while enabled', () => {
    open({ nodes: [{ id: 'api', displayName: 'Gateway' }] });
    baseReady();
    session.diff.setState({ enabled: true, canvasDiffs: new Map(), baseCanvases: new Map() });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.find((n) => n.id === 'api')!.data.diffStatus).toBeUndefined();
  });

  it('a project without extends renders exactly as before', () => {
    open({ nodes: [{ id: 'api', type: 'compute/service', position: pos(1) }] }, null);
    baseReady();
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.map((n) => n.id)).toEqual(['api']);
    expect(result.current.nodes[0].data.diffStatus).toBeUndefined();
  });

  it('keeps the node array stable across re-renders', () => {
    open({ nodes: [{ id: 'api', displayName: 'Gateway' }] });
    baseReady();
    const { result, rerender } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const first = result.current.nodes;
    rerender();
    expect(result.current.nodes).toBe(first);
  });
});

describe('useCanvasRenderer: layout of a project that extends another (1A)', () => {
  const pos = (x: number, y: number) => ({ x, y });

  function open(patch: Record<string, unknown>) {
    const loaded = { filePath: 'archcanvas/main.yaml', data: patch };
    session.file.setState({
      project: {
        root: loaded,
        canvases: new Map([['__root__', loaded]]),
        byFile: new Map([['archcanvas/main.yaml', loaded]]),
        errors: [],
        extends: 'core',
      } as never,
    });
  }
  const baseReady = (root: Record<string, unknown>) =>
    session.base.setState({ status: 'ready', baseName: 'core', version: 1, canvases: new Map([['__root__', root as never]]) });
  // The nodes a run has to place; the rest of its canvas is fixed.
  const idsOf = (run: { input: { canvas: { nodes?: Array<{ id: string; position?: unknown }> } } }) =>
    (run.input.canvas.nodes ?? []).filter((n) => !n.position).map((n) => n.id).sort();
  const settle = async () => { await act(async () => { await Promise.resolve(); }); };

  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map() });
    session.navigation.setState({ currentCanvasId: '__root__', breadcrumb: [{ canvasId: '__root__', displayName: 'Root' }], parentCanvasId: null, parentEdges: [] });
    session.diff.setState({ enabled: false, canvasDiffs: new Map(), baseCanvases: new Map() });
    session.base.getState().reset();
    await session.types.getState().initialize();
  });

  it('a base node is not draggable; an added node is', () => {
    open({ nodes: [{ id: 'mine', add: true, type: 'data/cache', position: pos(9, 9) }] });
    baseReady({ nodes: [{ id: 'api', type: 'compute/service', position: pos(1, 1) }] });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.find((n) => n.id === 'api')!.draggable).toBe(false);
    expect(result.current.nodes.find((n) => n.id === 'mine')!.draggable).toBeUndefined();
  });

  it('before the base is ready, an entry without add: true is not draggable; an add: true entry is', () => {
    open({ nodes: [{ id: 'api', description: 'mine', position: pos(1, 1) }, { id: 'mine', add: true, type: 'data/cache', position: pos(9, 9) }] });
    session.base.setState({ status: 'failed', baseName: 'core', canvases: new Map() });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes.find((n) => n.id === 'api')!.draggable).toBe(false);
    expect(result.current.nodes.find((n) => n.id === 'mine')!.draggable).toBeUndefined();
  });

  it('a base node with a patch position is drawn there', () => {
    open({ nodes: [{ id: 'api', position: pos(70, 80) }] });
    baseReady({ nodes: [{ id: 'api', type: 'compute/service' }] });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(pendingRuns).toHaveLength(0); // nothing to place: the patch gives the base node its position
    const api = result.current.nodes.find((n) => n.id === 'api');
    expect(api?.position).toEqual(pos(70, 80));
  });

  it('positionless base nodes take the placement of the base canvas alone', async () => {
    open({ nodes: [{ id: 'mine', add: true, type: 'data/cache' }] });
    baseReady({ nodes: [{ id: 'b1', type: 'compute/service' }, { id: 'b2', type: 'compute/service' }] });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.nodes).toEqual([]); // nothing drawn before the first placement
    expect(pendingRuns).toHaveLength(1);
    expect(idsOf(pendingRuns[0])).toEqual(['b1', 'b2']); // the base canvas alone, not the added node
    expect((pendingRuns[0].input.canvas.nodes ?? []).map((n) => n.id).sort()).toEqual(['b1', 'b2']);

    await act(async () => { pendingRuns[0].resolve(new Map([['b1', pos(10, 10)], ['b2', pos(10, 300)]])); });
    await settle();
    await act(async () => { pendingRuns[1].resolve(new Map([['mine', pos(10, 600)]])); });
    await settle();
    expect(result.current.nodes.find((n) => n.id === 'b1')!.position).toEqual(pos(10, 10));
    expect(result.current.nodes.find((n) => n.id === 'mine')!.position).toEqual(pos(10, 600));
  });

  it('an own node added to an empty base zone leaves the base-alone placement input unchanged', () => {
    const baseRoot = {
      nodes: [
        { id: 'z', type: 'zone/network', contains: [] },
        { id: 'b1', type: 'compute/service' },
        { id: 'b2', type: 'compute/service' },
      ],
    };
    baseReady(baseRoot);
    open({ nodes: [{ id: 'mine', add: true, type: 'data/cache' }] });
    const alone = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const before = pendingRuns[0].input as unknown as PlacementInput;
    alone.unmount();
    pendingRuns.length = 0;
    session.placement.getState().reset();

    open({
      nodes: [
        { id: 'z', contains: { append: ['mine'] } },
        { id: 'mine', add: true, type: 'data/cache' },
      ],
    });
    renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    const after = pendingRuns[0].input as unknown as PlacementInput;
    expect(after.framed).toBeUndefined();
    expect(placementKey(after)).toBe(placementKey(before));
  });

  it('a positionless added node is placed below all base nodes', async () => {
    open({ nodes: [{ id: 'mine', add: true, type: 'data/cache' }] });
    baseReady({ nodes: [{ id: 'b1', type: 'compute/service' }, { id: 'b2', type: 'compute/service', position: pos(0, 500) }] });
    renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(idsOf(pendingRuns[0])).toEqual(['b1']);
    await act(async () => { pendingRuns[0].resolve(new Map([['b1', pos(0, 0)]])); });
    await settle();
    // Stage 2: the added node alone, laid out against every base node.
    const stage2 = pendingRuns[1];
    expect(stage2).toBeDefined();
    expect(idsOf(stage2 as never)).toEqual(['mine']);
    const nodes = (stage2.input.canvas.nodes ?? []) as Array<{ id: string; position?: { x: number; y: number } }>;
    expect(nodes.find((n) => n.id === 'b1')!.position).toMatchObject(pos(0, 0));
    expect(nodes.find((n) => n.id === 'b2')!.position).toMatchObject(pos(0, 500));
    expect(nodes.find((n) => n.id === 'mine')!.position).toBeUndefined();
  });

  it('draws nothing, ghosts included, while the canvas awaits its first placement', () => {
    open({ nodes: [{ id: 'q', remove: true }] });
    baseReady({
      nodes: [{ id: 'q', type: 'compute/service' }, { id: 'api', type: 'compute/service', position: pos(1, 1) }, { id: 'z', type: 'compute/service' }],
      edges: [{ from: { node: 'q' }, to: { node: 'z' } }],
    });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(result.current.placementPending).toBe(true);
    expect(result.current.nodes).toEqual([]);
    expect(result.current.edges).toEqual([]);
  });

  it('a ghost of a positionless base node takes its base-alone placement', async () => {
    open({ nodes: [{ id: 'q', remove: true }] });
    baseReady({ nodes: [{ id: 'q', type: 'compute/service' }, { id: 'api', type: 'compute/service', position: pos(1, 1) }] });
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(idsOf(pendingRuns[0])).toEqual(['q']);
    await act(async () => { pendingRuns[0].resolve(new Map([['q', pos(333, 444)]])); });
    await settle();
    const q = result.current.nodes.find((n) => n.id === 'q')!;
    expect(q.data.diffStatus).toBe('removed');
    expect(q.position).toEqual(pos(333, 444));
  });
});

describe('useCanvasRenderer: zone frames', () => {
  const S = { width: 140, height: 60 };
  const measure = (m: Record<string, { width: number; height: number }>) =>
    act(() => session.nodeSize.getState().record(ROOT_CANVAS_KEY, Object.entries(m)));
  const nodeOf = <T extends { id: string }>(nodes: T[], id: string): T => nodes.find((n) => n.id === id)!;
  const stored = (id: string) =>
    session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.find((n) => n.id === id)!.position;

  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map(), pushed: new Map() });
    session.nodeSize.getState().reset();
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }], parentCanvasId: null, parentEdges: [] });
    session.diff.setState({ enabled: false, canvasDiffs: new Map(), baseCanvases: new Map() });
    session.base.getState().reset();
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await session.types.getState().initialize();
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Frames' },
        nodes: [
          { id: 'apps', type: 'zone/namespace', contains: ['api'], position: { x: 0, y: 0 } },
          { id: 'api', type: 'compute/service', position: { x: 100, y: 100 } },
          { id: 'db', type: 'data/database', position: { x: 600, y: 100 } },
          { id: 'stray', type: 'compute/service', position: { x: 110, y: 110 } },
        ],
      },
    });
  });

  afterEach(() => {
    // Unmount first: the hook subscribes to sizes, and a reset while mounted re-renders it outside act.
    cleanup();
    session.placement.setState({ pushed: new Map() });
    session.nodeSize.getState().reset();
  });

  it('draws the zone as a hidden frame until a size is recorded, then around its member', () => {
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ type: 'archZoneFrame', hidden: true });
    measure({ api: S, db: S, stray: S });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({
      hidden: false,
      position: { x: 76, y: 64 },
      width: 188,
      height: 120,
    });
  });

  it('a size update keeps every node object except frames and pushed nodes', () => {
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    measure({ api: S, db: S, stray: S });
    const before = result.current.nodes;
    measure({ api: { width: 300, height: 60 } });
    const after = result.current.nodes;
    expect(nodeOf(after, 'api')).toBe(nodeOf(before, 'api'));
    expect(nodeOf(after, 'db')).toBe(nodeOf(before, 'db'));
    expect(nodeOf(after, 'apps')).toMatchObject({ width: 348 });
  });

  it('shows a non-member pushed out without writing or dirtying', () => {
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    measure({ api: S, db: S, stray: S });
    expect(nodeOf(result.current.nodes, 'stray').position).not.toEqual({ x: 110, y: 110 });
    expect(session.placement.getState().pushed.get(ROOT_CANVAS_KEY)?.has('stray')).toBe(true);
    expect(session.file.getState().isDirty()).toBe(false);
    expect(stored('stray')).toEqual({ x: 110, y: 110 });
  });
});

describe('useCanvasRenderer: a zone that loses its last member', () => {
  const S = { width: 140, height: 60 };
  const nodeOf = <T extends { id: string }>(nodes: T[], id: string): T => nodes.find((n) => n.id === id)!;
  const stored = (id: string) =>
    session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.find((n) => n.id === id)!.position;
  const pushedSpot = (id: string) => session.placement.getState().pushed.get(ROOT_CANVAS_KEY)?.get(id);
  const undoDepth = () => session.history.getState().undoStack.length;
  const NODES = [
    // Stored before zones were frames: its own position is ignored while it has members.
    { id: 'apps', type: 'zone/namespace', contains: ['api'], position: { x: 0, y: 0 } },
    { id: 'vault', type: 'zone/vendor', contains: ['db'] },
    { id: 'api', type: 'compute/service', position: { x: 100, y: 100 } },
    { id: 'db', type: 'data/database', position: { x: 600, y: 100 } },
    { id: 'far', type: 'compute/service', position: { x: 0, y: 900 } },
    // Drawn empty at its own stored spot from the start.
    { id: 'spare', type: 'zone/vendor', contains: [], position: { x: 900, y: 100 } },
  ];

  const open = (nodes: unknown[] = NODES) =>
    seedAndOpen({ 'archcanvas/main.yaml': { apiVersion: 'archcanvas/v1', project: { name: 'Emptied' }, nodes } });
  const drawn = () => {
    const hook = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    act(() => session.nodeSize.getState().record(ROOT_CANVAS_KEY, [['api', S], ['db', S], ['far', S]]));
    return hook;
  };

  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map(), pushed: new Map() });
    session.nodeSize.getState().reset();
    session.history.getState().clear();
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }], parentCanvasId: null, parentEdges: [] });
    session.diff.setState({ enabled: false, canvasDiffs: new Map(), baseCanvases: new Map() });
    session.base.getState().reset();
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await session.types.getState().initialize();
    await open();
  });

  afterEach(() => {
    cleanup();
    session.placement.setState({ pushed: new Map() });
    session.nodeSize.getState().reset();
  });

  it("deleting a zone's only member leaves it an empty frame at its frame's last corner, on screen only", () => {
    const { result } = drawn();
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 }, width: 188, height: 120 });
    expect(nodeOf(result.current.nodes, 'vault')).toMatchObject({ position: { x: 576, y: 64 }, width: 188, height: 120 });

    act(() => {
      session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'api');
      session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'db');
    });
    // Neither jumps: not to the old stored spot, nor to a placement below everything.
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ hidden: false, position: { x: 76, y: 64 }, width: 240, height: 140 });
    expect(nodeOf(result.current.nodes, 'vault')).toMatchObject({ hidden: false, position: { x: 576, y: 64 }, width: 240, height: 140 });
    expect(result.current.placementPending).toBe(false);
    expect(pendingRuns).toHaveLength(0);
    expect(pushedSpot('apps')).toEqual({ x: 76, y: 64 });
    expect(pushedSpot('vault')).toEqual({ x: 576, y: 64 });
    expect(stored('apps')).toEqual({ x: 0, y: 0 });
    expect(stored('vault')).toBeUndefined();
  });

  it('the spot is written with the next position write, as one undo step; Undo shows it there still', () => {
    const { result } = drawn();
    act(() => {
      session.graph.getState().removeNode(ROOT_CANVAS_KEY, 'api');
    });
    const depth = undoDepth();

    act(() => {
      expect(commitMoves(session, ROOT_CANVAS_KEY, new Map([['far', { x: 0, y: 1000 }]])).ok).toBe(true);
    });
    expect(undoDepth()).toBe(depth + 1);
    expect(stored('apps')).toEqual({ x: 76, y: 64 });
    expect(stored('far')).toEqual({ x: 0, y: 1000 });

    act(() => session.history.getState().undo());
    expect(stored('apps')).toEqual({ x: 0, y: 0 });
    expect(stored('far')).toEqual({ x: 0, y: 900 });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 } });

    // The store's own position writes pin it too.
    act(() => {
      expect(session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'far', { x: 0, y: 1100 }).ok).toBe(true);
    });
    expect(undoDepth()).toBe(depth + 1);
    expect(stored('apps')).toEqual({ x: 76, y: 64 });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 }, width: 240, height: 140 });
  });

  it('an empty zone filled by a Move goes back to its stored spot on Undo; nothing is pushed and the next write keeps it', () => {
    const { result } = drawn();
    expect(nodeOf(result.current.nodes, 'spare')).toMatchObject({ position: { x: 900, y: 100 }, width: 240, height: 140 });

    act(() => {
      expect(commitMoves(session, ROOT_CANVAS_KEY, new Map([['far', { x: 950, y: 150 }]]), [{ nodeId: 'far', to: 'spare' }]).ok).toBe(true);
    });
    // Round its new member: its corner now is not its stored spot.
    expect(nodeOf(result.current.nodes, 'spare')).toMatchObject({ position: { x: 926, y: 114 } });

    act(() => session.history.getState().undo());
    expect(nodeOf(result.current.nodes, 'spare')).toMatchObject({ position: { x: 900, y: 100 }, width: 240, height: 140 });
    expect(pushedSpot('spare')).toBeUndefined();
    act(() => {
      expect(session.graph.getState().updateNodePosition(ROOT_CANVAS_KEY, 'api', { x: 110, y: 100 }).ok).toBe(true);
    });
    expect(stored('spare')).toEqual({ x: 900, y: 100 });
    expect(nodeOf(result.current.nodes, 'spare')).toMatchObject({ position: { x: 900, y: 100 } });
  });

  it('an edit on disk that empties a zone and moves it draws it at the new position, and the next app write keeps it', () => {
    const { result } = drawn();
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 } });
    const data = session.file.getState().getCanvas(ROOT_CANVAS_KEY)!.data;
    const edited = {
      ...data,
      nodes: data.nodes!.map((n) => (n.id === 'apps' ? { ...n, contains: [], position: { x: 300, y: 700 } } : n)),
    };
    act(() => session.file.getState().replaceFromDisk(ROOT_CANVAS_KEY, edited, 'h2'));
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 300, y: 700 }, width: 240, height: 140 });
    expect(pushedSpot('apps')).toBeUndefined();
    expect(session.file.getState().isDirty()).toBe(false);

    act(() => {
      expect(commitMoves(session, ROOT_CANVAS_KEY, new Map([['far', { x: 0, y: 1000 }]])).ok).toBe(true);
    });
    expect(stored('apps')).toEqual({ x: 300, y: 700 });
  });

  it('a Move that empties a zone, then Undo and Redo: at its corner, saved there; round its member; at its corner again', () => {
    const { result } = drawn();
    const leave = () => commitMoves(session, ROOT_CANVAS_KEY, new Map([['api', { x: 100, y: 500 }]]), [{ nodeId: 'api', from: 'apps' }]);
    act(() => {
      expect(leave().ok).toBe(true);
    });
    expect(stored('apps')).toEqual({ x: 76, y: 64 });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 }, width: 240, height: 140 });
    expect(pushedSpot('apps')).toBeUndefined();

    act(() => session.history.getState().undo());
    expect(stored('apps')).toEqual({ x: 0, y: 0 });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 }, width: 188, height: 120 });

    act(() => session.history.getState().redo());
    expect(stored('apps')).toEqual({ x: 76, y: 64 });
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 76, y: 64 }, width: 240, height: 140 });
    expect(pushedSpot('apps')).toBeUndefined();
  });

  it('opening never writes it: a project opened anew remembers nothing, so an empty zone is drawn where it is stored', async () => {
    drawn();
    cleanup();
    await open(NODES.map((n) => (n.id === 'apps' ? { ...n, contains: [] } : n)));
    const { result } = drawn();
    expect(nodeOf(result.current.nodes, 'apps')).toMatchObject({ position: { x: 0, y: 0 }, width: 240, height: 140 });
    expect(pushedSpot('apps')).toBeUndefined();
    expect(session.file.getState().isDirty()).toBe(false);
    expect(undoDepth()).toBe(0);
  });
});

describe('useCanvasRenderer: a zone with members waiting for placement', () => {
  const S = { width: 140, height: 60 };
  const edgeOf = (edges: Array<{ source: string; target: string }>, from: string, to: string) =>
    edges.find((e) => e.source === from && e.target === to);

  beforeEach(async () => {
    pendingRuns.length = 0;
    session.placement.setState({ results: new Map(), displayed: new Map(), pushed: new Map() });
    session.nodeSize.getState().reset();
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY, breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }], parentCanvasId: null, parentEdges: [] });
    session.diff.setState({ enabled: false, canvasDiffs: new Map(), baseCanvases: new Map() });
    session.base.getState().reset();
    session.file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    await session.types.getState().initialize();
    await seedAndOpen({
      'archcanvas/main.yaml': {
        apiVersion: 'archcanvas/v1',
        project: { name: 'Waiting' },
        nodes: [
          { id: 'core', type: 'zone/network', contains: ['api', 'cache'] },
          { id: 'api', type: 'compute/service', position: { x: 0, y: 0 } },
          { id: 'cache', type: 'data/cache' },
          { id: 'web', type: 'client/web-app', position: { x: 0, y: 300 } },
        ],
        edges: [
          { from: { node: 'web' }, to: { node: 'core' } },
          { from: { node: 'api' }, to: { node: 'cache' } },
        ],
      },
    });
  });

  afterEach(() => {
    cleanup();
    session.placement.setState({ pushed: new Map() });
    session.nodeSize.getState().reset();
  });

  it("is never placed, yet draws its frame and its edges once the frame has a rectangle", async () => {
    const { result } = renderHook(() => useCanvasRenderer(), { wrapper: wrapperFor(session) });
    await vi.waitFor(() => expect(pendingRuns.length).toBe(1));
    expect((pendingRuns[0].input as { groups?: unknown }).groups).toEqual([{ id: 'core', members: ['api', 'cache'] }]);
    expect((pendingRuns[0].input as { framed?: unknown }).framed).toEqual(['core']);
    await act(async () => {
      pendingRuns[0].resolve(new Map([['cache', { x: 280, y: 0 }]]));
    });
    await vi.waitFor(() => expect(result.current.placementPending).toBe(false));

    expect(result.current.nodes.find((n) => n.id === 'core')).toMatchObject({ type: 'archZoneFrame', hidden: true });
    expect(edgeOf(result.current.edges, 'api', 'cache')).toBeDefined();
    expect(edgeOf(result.current.edges, 'web', 'core')).toBeUndefined();

    act(() => session.nodeSize.getState().record(ROOT_CANVAS_KEY, [['api', S], ['cache', S], ['web', S]]));
    expect(result.current.nodes.find((n) => n.id === 'core')).toMatchObject({ hidden: false });
    expect(edgeOf(result.current.edges, 'web', 'core')).toBeDefined();
    expect(session.placement.getState().displayed.get(ROOT_CANVAS_KEY)?.has('core')).toBe(false);
  });
});
