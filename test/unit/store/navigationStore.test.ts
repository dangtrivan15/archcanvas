import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, openInSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function yamlOf(data: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas(data as any);
}

async function seedMultiCanvas(): Promise<void> {
  const fs = new InMemoryFileSystem();
  fs.seed({
    'archcanvas/main.yaml': yamlOf({
      apiVersion: 'archcanvas/v1',
      project: { name: 'Test' },
      nodes: [
        { id: 'svc-api', ref: 'svc-api.yaml' },
        { id: 'db', type: 'data/database' },
      ],
    }),
    'archcanvas/svc-api.yaml': yamlOf({
      id: 'svc-api',
      type: 'compute/service',
      displayName: 'API Service',
    }),
  });
  await session.file.getState().openProject(memorySource(fs));
}

describe('navigationStore', () => {
  beforeEach(() => {
    // Reset fileStore
    session.file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
    });
    // Reset navigationStore
    session.navigation.setState({
      currentCanvasId: ROOT_CANVAS_KEY,
      breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }],
      parentCanvasId: null,
      parentEdges: [],
      savedViewports: {},
    });
  });

  describe('initial state', () => {
    it('starts at ROOT_CANVAS_KEY', () => {
      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
    });

    it('has breadcrumb with a single root entry', () => {
      const { breadcrumb } = session.navigation.getState();
      expect(breadcrumb).toHaveLength(1);
      expect(breadcrumb[0].canvasId).toBe(ROOT_CANVAS_KEY);
      expect(breadcrumb[0].displayName).toBe('Root');
    });
  });

  describe('diveIn', () => {
    it('navigates into a RefNode and updates currentCanvasId', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');

      expect(session.navigation.getState().currentCanvasId).toBe('svc-api');
    });

    it('pushes a new breadcrumb entry with the canvas displayName', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');

      const { breadcrumb } = session.navigation.getState();
      expect(breadcrumb).toHaveLength(2);
      expect(breadcrumb[0].canvasId).toBe(ROOT_CANVAS_KEY);
      expect(breadcrumb[1].canvasId).toBe('svc-api');
      expect(breadcrumb[1].displayName).toBe('API Service');
    });

    it('is a no-op when node id does not exist', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('nonexistent-node');

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });

    it('is a no-op when the node is not a RefNode (InlineNode)', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('db');

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });

    it("opens a ref whose file isn't loaded, so the canvas area can say why", async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/main.yaml': yamlOf({
          apiVersion: 'archcanvas/v1',
          project: { name: 'Test' },
          nodes: [
            // ref points to a file that doesn't exist
            { id: 'ghost', ref: 'missing-canvas.yaml' },
          ],
        }),
      });
      await session.file.getState().openProject(memorySource(fs));

      session.navigation.getState().diveIn('ghost');

      expect(session.navigation.getState().currentCanvasId).toBe('ghost');
      expect(session.navigation.getState().breadcrumb.map((e) => e.displayName)).toEqual(['Root', 'ghost']);
      expect(session.navigation.getState().parentCanvasId).toBe(ROOT_CANVAS_KEY);
    });

    it('falls back to refNodeId as displayName when canvas has no displayName', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/main.yaml': yamlOf({
          apiVersion: 'archcanvas/v1',
          project: { name: 'Test' },
          nodes: [{ id: 'worker', ref: 'worker.yaml' }],
        }),
        'archcanvas/worker.yaml': yamlOf({
          id: 'worker',
          type: 'compute/service',
          // no displayName
        }),
      });
      await session.file.getState().openProject(memorySource(fs));

      session.navigation.getState().diveIn('worker');

      const { breadcrumb } = session.navigation.getState();
      expect(breadcrumb[1].displayName).toBe('worker');
    });
  });

  describe('goUp', () => {
    it('pops breadcrumb and restores parent canvasId', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      expect(session.navigation.getState().currentCanvasId).toBe('svc-api');

      session.navigation.getState().goUp();

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });

    it('is a no-op at root (breadcrumb length 1)', () => {
      session.navigation.getState().goUp();

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });
  });

  describe('goToRoot', () => {
    it('resets to root from a nested canvas', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().goToRoot();

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
      expect(session.navigation.getState().breadcrumb[0].canvasId).toBe(ROOT_CANVAS_KEY);
    });

    it('is a no-op when already at root', () => {
      session.navigation.getState().goToRoot();

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });
  });

  describe('goToBreadcrumb', () => {
    it('truncates breadcrumb to the specified index', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      expect(session.navigation.getState().breadcrumb).toHaveLength(2);

      session.navigation.getState().goToBreadcrumb(0);

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });

    it('navigates to the canvas at the given index', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().goToBreadcrumb(1);

      expect(session.navigation.getState().currentCanvasId).toBe('svc-api');
      expect(session.navigation.getState().breadcrumb).toHaveLength(2);
    });

    it('is a no-op for out-of-bounds index', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      const stateBefore = session.navigation.getState();

      session.navigation.getState().goToBreadcrumb(99);

      expect(session.navigation.getState().currentCanvasId).toBe(stateBefore.currentCanvasId);
      expect(session.navigation.getState().breadcrumb).toHaveLength(stateBefore.breadcrumb.length);
    });

    it('is a no-op for negative index', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().goToBreadcrumb(-1);

      expect(session.navigation.getState().currentCanvasId).toBe('svc-api');
    });
  });

  describe('parent context', () => {
    it('diveIn stores parentCanvasId and parentEdges', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/main.yaml': yamlOf({
          apiVersion: 'archcanvas/v1',
          project: { name: 'Test' },
          nodes: [
            { id: 'svc-api', ref: 'svc-api.yaml' },
            { id: 'db', type: 'data/database' },
          ],
          edges: [
            { from: { node: '@svc-api/handler' }, to: { node: 'db' }, label: 'persist' },
          ],
        }),
        'archcanvas/svc-api.yaml': yamlOf({
          id: 'svc-api',
          type: 'compute/service',
          displayName: 'API Service',
          nodes: [{ id: 'handler', type: 'compute/function' }],
        }),
      });
      await session.file.getState().openProject(memorySource(fs));

      session.navigation.getState().diveIn('svc-api');

      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(state.parentEdges).toHaveLength(1);
      expect(state.parentEdges[0].label).toBe('persist');
    });

    it('goUp clears parentCanvasId and parentEdges', async () => {
      const fs = new InMemoryFileSystem();
      fs.seed({
        'archcanvas/main.yaml': yamlOf({
          apiVersion: 'archcanvas/v1',
          project: { name: 'Test' },
          nodes: [
            { id: 'svc-api', ref: 'svc-api.yaml' },
            { id: 'db', type: 'data/database' },
          ],
          edges: [
            { from: { node: '@svc-api/handler' }, to: { node: 'db' } },
          ],
        }),
        'archcanvas/svc-api.yaml': yamlOf({
          id: 'svc-api',
          type: 'compute/service',
          nodes: [{ id: 'handler', type: 'compute/function' }],
        }),
      });
      await session.file.getState().openProject(memorySource(fs));

      session.navigation.getState().diveIn('svc-api');
      expect(session.navigation.getState().parentEdges).toHaveLength(1);

      session.navigation.getState().goUp();

      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBeNull();
      expect(state.parentEdges).toHaveLength(0);
    });

    it('goToRoot clears parentCanvasId and parentEdges', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().goToRoot();

      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBeNull();
      expect(state.parentEdges).toHaveLength(0);
    });

    it('goToBreadcrumb clears parentCanvasId and parentEdges', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().goToBreadcrumb(0);

      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBeNull();
      expect(state.parentEdges).toHaveLength(0);
    });

    it('navigateTo clears parentCanvasId and parentEdges', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().navigateTo(ROOT_CANVAS_KEY);

      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBeNull();
      expect(state.parentEdges).toHaveLength(0);
    });

    it('initial state has null parentCanvasId and empty parentEdges', () => {
      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBeNull();
      expect(state.parentEdges).toHaveLength(0);
    });

    it('diveIn stores empty parentEdges when parent has no edges', async () => {
      await seedMultiCanvas(); // seedMultiCanvas has no edges

      session.navigation.getState().diveIn('svc-api');

      const state = session.navigation.getState();
      expect(state.parentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(state.parentEdges).toHaveLength(0);
    });
  });

  describe('navigateTo', () => {
    it('jumps directly to a canvas with root + target breadcrumb', async () => {
      await seedMultiCanvas();

      session.navigation.getState().navigateTo('svc-api');

      expect(session.navigation.getState().currentCanvasId).toBe('svc-api');

      const { breadcrumb } = session.navigation.getState();
      expect(breadcrumb).toHaveLength(2);
      expect(breadcrumb[0].canvasId).toBe(ROOT_CANVAS_KEY);
      expect(breadcrumb[1].canvasId).toBe('svc-api');
    });

    it('navigates to root when given ROOT_CANVAS_KEY', async () => {
      await seedMultiCanvas();

      session.navigation.getState().diveIn('svc-api');
      session.navigation.getState().navigateTo(ROOT_CANVAS_KEY);

      expect(session.navigation.getState().currentCanvasId).toBe(ROOT_CANVAS_KEY);
      expect(session.navigation.getState().breadcrumb).toHaveLength(1);
    });

    it('uses canvas displayName in breadcrumb', async () => {
      await seedMultiCanvas();

      session.navigation.getState().navigateTo('svc-api');

      const { breadcrumb } = session.navigation.getState();
      expect(breadcrumb[1].displayName).toBe('API Service');
    });

    it('falls back to canvasId as displayName when canvas is not loaded', () => {
      // No project open — fileStore returns undefined for any canvas

      session.navigation.getState().navigateTo('orphan-canvas');

      const { breadcrumb } = session.navigation.getState();
      expect(breadcrumb[1].displayName).toBe('orphan-canvas');
    });
  });

  describe('savedViewports', () => {
    it('starts with an empty savedViewports map', () => {
      expect(session.navigation.getState().savedViewports).toEqual({});
    });

    it('saveViewport stores viewport for a canvas', () => {
      session.navigation.getState().saveViewport(ROOT_CANVAS_KEY, { x: 100, y: 200, zoom: 1.5 });

      expect(session.navigation.getState().savedViewports[ROOT_CANVAS_KEY]).toEqual({
        x: 100, y: 200, zoom: 1.5,
      });
    });

    it('getSavedViewport retrieves a saved viewport', () => {
      session.navigation.getState().saveViewport('canvas-a', { x: 50, y: 75, zoom: 2 });

      const vp = session.navigation.getState().getSavedViewport('canvas-a');
      expect(vp).toEqual({ x: 50, y: 75, zoom: 2 });
    });

    it('getSavedViewport returns undefined for unsaved canvas', () => {
      expect(session.navigation.getState().getSavedViewport('unknown')).toBeUndefined();
    });

    it('saveViewport overwrites previous viewport for the same canvas', () => {
      const store = session.navigation.getState();
      store.saveViewport('canvas-a', { x: 10, y: 20, zoom: 1 });
      store.saveViewport('canvas-a', { x: 99, y: 88, zoom: 3 });

      expect(session.navigation.getState().getSavedViewport('canvas-a')).toEqual({
        x: 99, y: 88, zoom: 3,
      });
    });

    it('saveViewport does not affect other canvases', () => {
      const store = session.navigation.getState();
      store.saveViewport('canvas-a', { x: 1, y: 2, zoom: 1 });
      store.saveViewport('canvas-b', { x: 3, y: 4, zoom: 2 });

      expect(session.navigation.getState().getSavedViewport('canvas-a')).toEqual({ x: 1, y: 2, zoom: 1 });
      expect(session.navigation.getState().getSavedViewport('canvas-b')).toEqual({ x: 3, y: 4, zoom: 2 });
    });
  });

  // A node of the same id on the canvas entered is another node: the selection stays behind.
  describe('every route to another canvas leaves the selection behind', () => {
    const nav = () => session.navigation.getState();
    const routes: [string, 'root' | 'subsystem', () => void][] = [
      ['diveIn', 'root', () => nav().diveIn('svc-api')],
      ['goUp', 'subsystem', () => nav().goUp()],
      ['goToRoot', 'subsystem', () => nav().goToRoot()],
      ['goToBreadcrumb', 'subsystem', () => nav().goToBreadcrumb(0)],
      ['navigateTo a subsystem', 'root', () => nav().navigateTo('svc-api')],
      ['navigateTo the root', 'subsystem', () => nav().navigateTo(ROOT_CANVAS_KEY)],
    ];

    for (const [name, from, go] of routes) {
      it(name, async () => {
        await seedMultiCanvas();
        if (from === 'subsystem') nav().diveIn('svc-api');
        const before = nav().currentCanvasId;
        session.canvas.setState({ selectedNodeIds: new Set(['db']), selectedEdgeKeys: new Set(['db→svc-api']) });

        go();

        expect(nav().currentCanvasId).not.toBe(before);
        expect(session.canvas.getState().selectedNodeIds.size).toBe(0);
        expect(session.canvas.getState().selectedEdgeKeys.size).toBe(0);
      });
    }
  });

  describe('an extending project', () => {
    it('dives into a base subsystem the patch never mentions, and takes its name from the base', () => {
      const loaded = { filePath: 'archcanvas/main.yaml', data: { nodes: [] } };
      session.file.setState({
        project: {
          root: loaded,
          canvases: new Map([[ROOT_CANVAS_KEY, loaded]]),
          byFile: new Map([['archcanvas/main.yaml', loaded]]),
          errors: [],
          extends: 'core',
        } as never,
      });
      session.base.setState({
        status: 'ready',
        baseName: 'core',
        version: 1,
        canvases: new Map([
          [ROOT_CANVAS_KEY, { nodes: [{ id: 'svc', ref: 'svc.yaml' }], edges: [{ from: { node: 'svc' }, to: { node: 'x' } }] } as never],
          ['svc', { displayName: 'Service', nodes: [] } as never],
        ]),
      });
      session.navigation.getState().diveIn('svc');
      const nav = session.navigation.getState();
      expect(nav.currentCanvasId).toBe('svc');
      expect(nav.breadcrumb[1].displayName).toBe('Service');
      expect(nav.parentEdges).toHaveLength(1);
      session.base.getState().reset();
    });
  });
});

describe('openPath', () => {
  const nested = {
    'archcanvas/main.yaml': {
      apiVersion: 'archcanvas/v1',
      project: { name: 'Test' },
      nodes: [{ id: 'a', ref: 'a.yaml' }, { id: 'x', type: 'data/database' }],
      edges: [{ from: { node: 'a' }, to: { node: 'x' } }],
    },
    'archcanvas/a.yaml': {
      id: 'a',
      type: 'compute/service',
      displayName: 'Alpha',
      nodes: [{ id: 'b', ref: 'b.yaml' }, { id: 'y', type: 'data/database' }],
      edges: [{ from: { node: 'b' }, to: { node: 'y' } }],
    },
    'archcanvas/b.yaml': { id: 'b', type: 'compute/service', displayName: 'Beta' },
  };
  const pick = (s: Session) => {
    const { currentCanvasId, breadcrumb, parentCanvasId, parentEdges } = s.navigation.getState();
    return { currentCanvasId, breadcrumb, parentCanvasId, parentEdges };
  };

  it('leaves the state goToRoot then diveIn per id would', async () => {
    const a = createTestSession();
    const b = createTestSession();
    await openInSession(a, nested);
    await openInSession(b, nested);

    a.navigation.getState().goToRoot();
    a.navigation.getState().diveIn('a');
    a.navigation.getState().diveIn('b');
    b.navigation.getState().openPath(['a', 'b']);

    expect(pick(a).breadcrumb.map((e) => e.displayName)).toEqual(['Root', 'Alpha', 'Beta']);
    expect(pick(a).parentEdges).toHaveLength(1);
    expect(pick(b)).toEqual(pick(a));
  });

  it('goes to the root with an empty path', async () => {
    const s = createTestSession();
    await openInSession(s, nested);
    s.navigation.getState().openPath(['a']);
    s.navigation.getState().openPath([]);
    expect(pick(s)).toEqual({
      currentCanvasId: ROOT_CANVAS_KEY,
      breadcrumb: [{ canvasId: ROOT_CANVAS_KEY, displayName: 'Root' }],
      parentCanvasId: null,
      parentEdges: [],
    });
  });

  it('clears the selection like any move to another canvas', async () => {
    const s = createTestSession();
    await openInSession(s, nested);
    s.canvas.getState().selectNodes(['a']);
    s.navigation.getState().openPath(['a']);
    expect(s.canvas.getState().selectedNodeIds.size).toBe(0);
  });
});
