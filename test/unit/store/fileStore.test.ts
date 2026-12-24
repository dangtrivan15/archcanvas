import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas, parseCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { stringify } from 'yaml';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { memorySource } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import type { Session } from '@/session';
import { createTestSession } from '../../helpers/session';

// The file store on a session of the test's own. Opening, saving and the recent list through the open store,
// the shell's side, are in fileStore.shell.test.ts.

function yamlOf(data: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return serializeCanvas(data as any);
}

/** Create an InMemoryFileSystem seeded with a minimal valid project */
function createSeededFs(name = 'Test'): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed({
    'archcanvas/main.yaml': yamlOf({
      apiVersion: 'archcanvas/v1',
      project: { name },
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
  return fs;
}

describe('fileStore', () => {
  let session: Session;
  let fs: InMemoryFileSystem;

  beforeEach(() => {
    session = createTestSession();
    fs = createSeededFs();
  });

  // =========================================================================
  // Existing tests (unchanged behavior)
  // =========================================================================

  describe('openProject', () => {
    it('transitions to loading then loaded', async () => {
      const promise = session.file.getState().openProject(memorySource(fs));
      expect(session.file.getState().status).toBe('loading');

      await promise;
      expect(session.file.getState().status).toBe('loaded');
      expect(session.file.getState().project).not.toBeNull();
      expect(session.file.getState().error).toBeNull();
    });

    it('sets project data correctly', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const { project } = session.file.getState();
      expect(project?.root.data.project?.name).toBe('Test');
      expect(project?.canvases.has('svc-api')).toBe(true);
    });

    it('clears placements left over from the previous project', async () => {
      session.placement.setState({
        results: new Map([[ROOT_CANVAS_KEY, { key: 'k', positions: new Map([['a', { x: 1, y: 1 }]]) }]]),
        displayed: new Map([[ROOT_CANVAS_KEY, new Map([['a', { x: 1, y: 1 }]])]]),
      });
      await session.file.getState().openProject(memorySource(fs));
      expect(session.placement.getState().results.size).toBe(0);
      expect(session.placement.getState().displayed.size).toBe(0);
    });

    it('clears dirty canvases on load', async () => {
      session.file.setState({ dirtyCanvases: new Set(['old']) });
      await session.file.getState().openProject(memorySource(fs));
      expect(session.file.getState().dirtyCanvases.size).toBe(0);
    });

    it('sets needs_onboarding for empty directory (no archcanvas/)', async () => {
      const emptyFs = new InMemoryFileSystem();
      await session.file.getState().openProject(memorySource(emptyFs));
      expect(session.file.getState().status).toBe('needs_onboarding');
      expect((session.file.getState().fs as GatedFileSystem).inner).toBe(emptyFs);
      expect(session.file.getState().error).toBeNull();
    });

    it('sets error status on corrupt YAML', async () => {
      const corruptFs = new InMemoryFileSystem();
      corruptFs.seed({ 'archcanvas/main.yaml': '{{ invalid yaml: [' });
      await session.file.getState().openProject(memorySource(corruptFs));
      expect(session.file.getState().status).toBe('error');
      expect(session.file.getState().error).toBeTruthy();
    });
  });

  describe('markDirty', () => {
    it('adds canvas ID to dirty set', () => {
      session.file.getState().markDirty('svc-api');
      expect(session.file.getState().dirtyCanvases.has('svc-api')).toBe(true);
    });

    it('does not duplicate entries', () => {
      session.file.getState().markDirty('svc-api');
      session.file.getState().markDirty('svc-api');
      expect(session.file.getState().dirtyCanvases.size).toBe(1);
    });
  });

  describe('saveCanvas', () => {
    it('writes to file system and clears dirty flag', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty('svc-api');

      await session.file.getState().saveCanvas(fs, 'svc-api');

      expect(session.file.getState().dirtyCanvases.has('svc-api')).toBe(false);
      const written = await fs.readFile('archcanvas/svc-api.yaml');
      expect(written).toContain('API Service');
    });
  });

  describe('saveAll', () => {
    it('saves all dirty canvases', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      session.file.getState().markDirty('svc-api');

      await session.file.getState().saveAll(fs);

      expect(session.file.getState().dirtyCanvases.size).toBe(0);
    });
  });

  describe('saveAll partial-failure handling', () => {
    it('continues saving after one canvas fails', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      session.file.getState().markDirty('svc-api');

      // Make the root canvas fail to save
      fs.failOnWrite('archcanvas/main.yaml');

      await session.file.getState().saveAll(fs);

      // svc-api should be saved (removed from dirty set)
      expect(session.file.getState().dirtyCanvases.has('svc-api')).toBe(false);
      // Root canvas should remain dirty (save failed)
      expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
      // Error should be set
      expect(session.file.getState().error).toContain('Failed to save');
      expect(session.file.getState().error).toContain(ROOT_CANVAS_KEY);
    });

    it('saves remaining canvases when second canvas fails', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      session.file.getState().markDirty('svc-api');

      // Make svc-api fail
      fs.failOnWrite('archcanvas/svc-api.yaml');

      await session.file.getState().saveAll(fs);

      // Root should be saved
      expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      // svc-api should remain dirty
      expect(session.file.getState().dirtyCanvases.has('svc-api')).toBe(true);
      // Error set
      expect(session.file.getState().error).toContain('svc-api');
    });

    it('reports all failures when all saves fail', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      session.file.getState().markDirty('svc-api');

      fs.failOnWrite('archcanvas/main.yaml');
      fs.failOnWrite('archcanvas/svc-api.yaml');

      await session.file.getState().saveAll(fs);

      // Both should remain dirty
      expect(session.file.getState().dirtyCanvases.size).toBe(2);
      // Error should mention both
      expect(session.file.getState().error).toContain(ROOT_CANVAS_KEY);
      expect(session.file.getState().error).toContain('svc-api');
    });

    it('does not set error when all saves succeed', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      session.file.getState().markDirty('svc-api');

      await session.file.getState().saveAll(fs);

      expect(session.file.getState().dirtyCanvases.size).toBe(0);
      expect(session.file.getState().error).toBeNull();
    });

    it('error message includes failing canvas IDs', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty('svc-api');

      fs.failOnWrite('archcanvas/svc-api.yaml');

      await session.file.getState().saveAll(fs);

      expect(session.file.getState().error).toMatch(/Failed to save:.*svc-api/);
    });
  });

  describe('getCanvas / getRootCanvas', () => {
    it('getCanvas returns canvas by ID', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const canvas = session.file.getState().getCanvas('svc-api');
      expect(canvas?.data.displayName).toBe('API Service');
    });

    it('getCanvas returns undefined for unknown ID', async () => {
      await session.file.getState().openProject(memorySource(fs));
      expect(session.file.getState().getCanvas('nonexistent')).toBeUndefined();
    });

    it('getRootCanvas returns the root', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const root = session.file.getState().getRootCanvas();
      expect(root?.data.project?.name).toBe('Test');
    });
  });

  describe('updateCanvasData', () => {
    it('replaces canvas data and marks dirty', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const canvas = session.file.getState().getCanvas('svc-api')!;
      const mutatedData = { ...canvas.data, displayName: 'Modified Service' };

      session.file.getState().updateCanvasData('svc-api', mutatedData);

      const updated = session.file.getState().getCanvas('svc-api')!;
      expect(updated.data.displayName).toBe('Modified Service');
      expect(session.file.getState().dirtyCanvases.has('svc-api')).toBe(true);
    });

    it('saves the edited data after updateCanvasData', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const canvas = session.file.getState().getCanvas('svc-api')!;

      const mutatedData = { ...canvas.data, displayName: 'Modified Service' };
      session.file.getState().updateCanvasData('svc-api', mutatedData);

      const updated = session.file.getState().getCanvas('svc-api')!;
      expect(updated.data.displayName).toBe('Modified Service');

      await session.file.getState().saveCanvas(fs, 'svc-api');
      const written = await fs.readFile('archcanvas/svc-api.yaml');
      expect(written).toContain('Modified Service');
    });

    it('triggers Zustand re-render by creating a new project reference', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const projectBefore = session.file.getState().project;

      const canvas = session.file.getState().getCanvas('svc-api')!;
      const mutatedData = { ...canvas.data, displayName: 'New Name' };
      session.file.getState().updateCanvasData('svc-api', mutatedData);

      const projectAfter = session.file.getState().project;
      expect(projectAfter).not.toBe(projectBefore);
    });

    it('updates root canvas via ROOT_CANVAS_KEY', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const root = session.file.getState().getRootCanvas()!;
      const mutatedData = { ...root.data, displayName: 'Modified Root' };

      session.file.getState().updateCanvasData(ROOT_CANVAS_KEY, mutatedData);

      const updatedRoot = session.file.getState().getRootCanvas()!;
      expect(updatedRoot.data.displayName).toBe('Modified Root');
      expect(session.file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);

      // project.root and canvases.get(ROOT_CANVAS_KEY) should be the same object
      const fromMap = session.file.getState().getCanvas(ROOT_CANVAS_KEY);
      expect(fromMap).toBe(updatedRoot);
    });

    it('is a no-op for unknown canvasId', async () => {
      await session.file.getState().openProject(memorySource(fs));
      const projectBefore = session.file.getState().project;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session.file.getState().updateCanvasData('nonexistent', {} as any);

      expect(session.file.getState().project).toBe(projectBefore);
      expect(session.file.getState().dirtyCanvases.has('nonexistent')).toBe(false);
    });

    it('is a no-op when no project is loaded', () => {
      // store is in idle state with no project
      expect(session.file.getState().project).toBeNull();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session.file.getState().updateCanvasData('svc-api', {} as any);

      // Should not throw; state unchanged
      expect(session.file.getState().project).toBeNull();
    });
  });

  // =========================================================================
  // New persistence UI tests (Contract C7)
  // =========================================================================

  describe('save() — C7.2, C7.3', () => {
    it('is a no-op when fs is null (project guard ensures this is unreachable)', async () => {
      // Manually set project without fs to simulate unreachable state
      // (openProject now always sets fs, so we must set state directly)
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);

      // Reset fs to null to simulate the "no fs" guard path
      session.file.setState({ fs: null });
      expect(session.file.getState().fs).toBeNull();

      await session.file.getState().save();

      // fs still null, dirty canvases still present — save was a no-op
      expect(session.file.getState().fs).toBeNull();
      expect(session.file.getState().dirtyCanvases.size).toBe(1);
    });
  });

  describe('isDirty() — C7.7', () => {
    it('returns false when no canvases are dirty', () => {
      expect(session.file.getState().isDirty()).toBe(false);
    });

    it('returns true when at least one canvas is dirty', () => {
      session.file.getState().markDirty('svc-api');
      expect(session.file.getState().isDirty()).toBe(true);
    });

    it('returns false after all dirty canvases are saved', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      expect(session.file.getState().isDirty()).toBe(true);

      await session.file.getState().saveAll(fs);
      expect(session.file.getState().isDirty()).toBe(false);
    });
  });

  describe('disk reconciliation actions', () => {
    const nodeIds = (id: string) => session.file.getState().getCanvas(id)!.data.nodes!.map((n) => n.id);

    it('replaceFromDisk sets data and diskHash, keeps root and byFile in sync, and leaves the canvas clean', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty(ROOT_CANVAS_KEY);
      const text = yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'only', type: 'data/cache' }] });
      const { data } = parseCanvas(text);
      session.file.getState().replaceFromDisk(ROOT_CANVAS_KEY, data, 'h1');
      const s = session.file.getState();
      const canvas = s.getCanvas(ROOT_CANVAS_KEY)!;
      expect(canvas.data).toBe(data);
      expect(canvas.diskHash).toBe('h1');
      expect(s.project!.root).toBe(canvas);
      expect(s.project!.byFile.get(canvas.filePath)).toBe(canvas);
      expect(s.dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      expect(nodeIds(ROOT_CANVAS_KEY)).toEqual(['only']);
    });

    it('unloadCanvas removes the canvas everywhere and records the issue', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().markDirty('svc-api');
      const issue = { code: 'ref-load-failed' as const, severity: 'error' as const, file: 'archcanvas/main.yaml', message: 'gone' };
      session.file.getState().unloadCanvas('svc-api', issue);
      const s = session.file.getState();
      expect(s.project!.canvases.has('svc-api')).toBe(false);
      expect(s.project!.byFile.has('archcanvas/svc-api.yaml')).toBe(false);
      expect(s.dirtyCanvases.has('svc-api')).toBe(false);
      expect(s.project!.errors).toContainEqual(issue);
    });

    it('addLoadedCanvas registers a clean canvas that keeps its disk hash', async () => {
      await session.file.getState().openProject(memorySource(fs));
      session.file.getState().addLoadedCanvas('cache', {
        filePath: 'archcanvas/cache.yaml',
        data: { id: 'cache', type: 'compute/service' } as never,
        diskHash: 'h1',
      });
      const s = session.file.getState();
      expect(s.project!.canvases.get('cache')).toMatchObject({ diskHash: 'h1' });
      expect(s.project!.byFile.get('archcanvas/cache.yaml')).toBe(s.project!.canvases.get('cache'));
      expect(s.dirtyCanvases.has('cache')).toBe(false);
    });
  });
});

describe('fileStore — base loading', () => {
  const y = (d: Record<string, unknown>) => stringify(d);
  const baseFs = () => {
    const b = new InMemoryFileSystem('core');
    b.seed({ 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', project: { name: 'Core' }, nodes: [{ id: 'api', type: 'compute/service' }] }) });
    return b;
  };
  const extending = (name: string) => {
    const f = new InMemoryFileSystem(name);
    f.seed({
      'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: 'core' } }, nodes: [{ id: 'x', add: true, type: 'data/database' }] }),
    });
    return f;
  };

  const REV_A = 'a'.repeat(40);
  const REV_B = 'b'.repeat(40);
  /** acme/core: `api` at REV_A; `api` and `web` at REV_B. */
  const github = () =>
    fakeGitHub([
      {
        owner: 'acme',
        repo: 'core',
        commits: {
          [REV_A]: { 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', nodes: [{ id: 'api', type: 'compute/service' }] }) },
          [REV_B]: {
            'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', nodes: [{ id: 'api', type: 'compute/service' }, { id: 'web', type: 'compute/service' }] }),
          },
        },
      },
    ]);
  const pinned = (rev: string) =>
    y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { git: 'https://github.com/acme/core', rev } } });
  let session: Session;
  const baseNodes = () => session.base.getState().canvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id);

  beforeEach(() => {
    session = createTestSession({ openBase: async () => baseFs() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opening a project with extends starts the base load', async () => {
    await session.file.getState().openProject(memorySource(extending('app')));
    expect(session.file.getState().status).toBe('loaded');
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
  });

  it('opens the project without waiting for a slow base', async () => {
    let release!: () => void;
    session.base.getState().setOpenerOverride(() => new Promise((r) => { release = () => r(baseFs()); }));
    await session.file.getState().openProject(memorySource(extending('app')));
    expect(session.file.getState().status).toBe('loaded');
    expect(session.base.getState().status).toBe('loading');
    release();
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
  });

  it('opening another project resets baseStore', async () => {
    await session.file.getState().openProject(memorySource(extending('app')));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    await session.file.getState().openProject(memorySource(createSeededFs('other')));
    expect(session.base.getState().status).toBe('idle');
    expect(session.base.getState().canvases.size).toBe(0);
  });

  it('a same-project reload (diskSync) keeps baseStore', async () => {
    const app = extending('app');
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    const version = session.base.getState().version;
    await session.file.getState().loadProject(session.file.getState().fs!);
    expect(session.base.getState().status).toBe('ready');
    expect(session.base.getState().version).toBe(version);
  });

  it('a same-project reload after an old path entry is replaced by a pin loads the base', async () => {
    session.base.getState().setOpenerOverride(null);
    vi.stubGlobal('fetch', github().fetch);
    const app = new InMemoryFileSystem('app');
    app.seed({ 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: '../core' } } }) });
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('failed'));
    expect(session.base.getState().failureKind).toBe('invalid');
    // The user (or an agent) fixes the entry; the disk reload calls loadProject with the same filesystem.
    await app.writeFile('archcanvas/main.yaml', pinned(REV_A));
    await session.file.getState().loadProject(session.file.getState().fs!);
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    expect(baseNodes()).toEqual(['api']);
  });

  it('a same-project reload while the base is not ready tries the base again', async () => {
    let reachable = false;
    session.base.getState().setOpenerOverride(async () => {
      if (!reachable) throw new Error('no project found there');
      return baseFs();
    });
    const app = extending('app');
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('failed'));
    reachable = true;
    await session.file.getState().loadProject(session.file.getState().fs!);
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
  });

  it('reloads the base when the extends pin changes on disk', async () => {
    session.base.getState().setOpenerOverride(null);
    vi.stubGlobal('fetch', github().fetch);
    const app = new InMemoryFileSystem('app');
    app.seed({ 'archcanvas/main.yaml': pinned(REV_A) });
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    expect(baseNodes()).toEqual(['api']);
    const version = session.base.getState().version;
    await app.writeFile('archcanvas/main.yaml', pinned(REV_B));
    await session.file.getState().loadProject(session.file.getState().fs!);
    await vi.waitFor(() => expect(session.base.getState().version).toBeGreaterThan(version));
    expect(session.base.getState().status).toBe('ready');
    expect(baseNodes()).toEqual(['api', 'web']);
  });

  it('keeps a ready base when an unrelated field of main.yaml changes', async () => {
    session.base.getState().setOpenerOverride(null);
    const fake = github();
    vi.stubGlobal('fetch', fake.fetch);
    const app = new InMemoryFileSystem('app');
    app.seed({ 'archcanvas/main.yaml': pinned(REV_A) });
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    const version = session.base.getState().version;
    const requests = fake.requests.length;
    // The same pin, written differently, next to a new node of this project's own.
    await app.writeFile(
      'archcanvas/main.yaml',
      y({
        apiVersion: 'archcanvas/v1',
        extends: 'core',
        projects: { core: { git: 'https://github.com/Acme/Core.git', rev: REV_A.toUpperCase(), path: '.' } },
        nodes: [{ id: 'x', add: true, type: 'data/database' }],
      }),
    );
    await session.file.getState().loadProject(session.file.getState().fs!);
    expect(session.file.getState().project!.root.data.nodes!.map((n) => n.id)).toEqual(['x']);
    expect(session.base.getState().status).toBe('ready');
    expect(session.base.getState().version).toBe(version);
    expect(fake.requests).toHaveLength(requests);
  });

  it('a same-project reload that names another base loads that one', async () => {
    const app = extending('app');
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    const version = session.base.getState().version;
    await app.writeFile('archcanvas/main.yaml', y({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: { path: 'platform' } } }));
    await session.file.getState().loadProject(session.file.getState().fs!);
    await vi.waitFor(() => expect(session.base.getState().baseName).toBe('platform'));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    expect(session.base.getState().version).toBeGreaterThan(version);
  });

  it('a same-project reload that changes extends loads again, and dropping extends resets', async () => {
    const app = extending('app');
    await session.file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(session.base.getState().status).toBe('ready'));
    await app.writeFile('archcanvas/main.yaml', y({ apiVersion: 'archcanvas/v1', project: { name: 'App' }, nodes: [{ id: 'x', type: 'data/database' }] }));
    await session.file.getState().loadProject(session.file.getState().fs!);
    expect(session.base.getState().status).toBe('idle');
  });
});

describe('fileStore — raiseError', () => {
  let session: Session;
  beforeEach(() => {
    session = createTestSession();
  });

  it('sets the message and counts one raise', () => {
    session.file.getState().raiseError('boom');
    const s = session.file.getState();
    expect(s.error).toBe('boom');
    expect(s.errorsRaised).toBe(1);
  });

  it('leaves status alone unless asked', () => {
    session.file.setState({ status: 'loaded' });
    session.file.getState().raiseError('boom');
    expect(session.file.getState().status).toBe('loaded');
    session.file.getState().raiseError('again', { status: 'error' });
    expect(session.file.getState().status).toBe('error');
    expect(session.file.getState().errorsRaised).toBe(2);
  });
});
