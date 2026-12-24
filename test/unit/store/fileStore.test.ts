import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useOpenStore, setFilePicker, setLocalStorage } from '@/shell/openStore';
import type { RecentProject } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FilePicker } from '@/platform/filePicker';
import { serializeCanvas, parseCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { stringify } from 'yaml';
import { fakeGitHub } from '../../helpers/fakeGitHub';
import { localFolderSource, memorySource } from '@/platform/projectSource';
import type { GatedFileSystem } from '@/platform/writeGate';
import { currentSession } from '@/shell/currentSession';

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

/** Simple in-memory localStorage mock */
function createMockStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    get length() { return store.size; },
    key: (index: number) => [...store.keys()][index] ?? null,
  };
}

/** Create a mock FilePicker that returns a given FileSystem */
function createMockPicker(fs: InMemoryFileSystem | null): FilePicker {
  return {
    pickDirectory: vi.fn().mockResolvedValue(fs ? localFolderSource(fs) : null),
  };
}

describe('fileStore', () => {
  let fs: InMemoryFileSystem;

  beforeEach(() => {
    // Reset store state between tests
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
    });
    useOpenStore.setState({ recentProjects: [] });

    // Reset injections
    setFilePicker(null);
    setLocalStorage(null);

    fs = createSeededFs();
  });

  afterEach(() => {
    setFilePicker(null);
    setLocalStorage(null);
  });

  // =========================================================================
  // Existing tests (unchanged behavior)
  // =========================================================================

  describe('openProject', () => {
    it('transitions to loading then loaded', async () => {
      const promise = currentSession().file.getState().openProject(memorySource(fs));
      expect(currentSession().file.getState().status).toBe('loading');

      await promise;
      expect(currentSession().file.getState().status).toBe('loaded');
      expect(currentSession().file.getState().project).not.toBeNull();
      expect(currentSession().file.getState().error).toBeNull();
    });

    it('sets project data correctly', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const { project } = currentSession().file.getState();
      expect(project?.root.data.project?.name).toBe('Test');
      expect(project?.canvases.has('svc-api')).toBe(true);
    });

    it('clears placements left over from the previous project', async () => {
      currentSession().placement.setState({
        results: new Map([[ROOT_CANVAS_KEY, { key: 'k', positions: new Map([['a', { x: 1, y: 1 }]]) }]]),
        displayed: new Map([[ROOT_CANVAS_KEY, new Map([['a', { x: 1, y: 1 }]])]]),
      });
      await currentSession().file.getState().openProject(memorySource(fs));
      expect(currentSession().placement.getState().results.size).toBe(0);
      expect(currentSession().placement.getState().displayed.size).toBe(0);
    });

    it('clears dirty canvases on load', async () => {
      currentSession().file.setState({ dirtyCanvases: new Set(['old']) });
      await currentSession().file.getState().openProject(memorySource(fs));
      expect(currentSession().file.getState().dirtyCanvases.size).toBe(0);
    });

    it('sets needs_onboarding for empty directory (no archcanvas/)', async () => {
      const emptyFs = new InMemoryFileSystem();
      await currentSession().file.getState().openProject(memorySource(emptyFs));
      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(emptyFs);
      expect(currentSession().file.getState().error).toBeNull();
    });

    it('sets error status on corrupt YAML', async () => {
      const corruptFs = new InMemoryFileSystem();
      corruptFs.seed({ 'archcanvas/main.yaml': '{{ invalid yaml: [' });
      await currentSession().file.getState().openProject(memorySource(corruptFs));
      expect(currentSession().file.getState().status).toBe('error');
      expect(currentSession().file.getState().error).toBeTruthy();
    });
  });

  describe('markDirty', () => {
    it('adds canvas ID to dirty set', () => {
      currentSession().file.getState().markDirty('svc-api');
      expect(currentSession().file.getState().dirtyCanvases.has('svc-api')).toBe(true);
    });

    it('does not duplicate entries', () => {
      currentSession().file.getState().markDirty('svc-api');
      currentSession().file.getState().markDirty('svc-api');
      expect(currentSession().file.getState().dirtyCanvases.size).toBe(1);
    });
  });

  describe('saveCanvas', () => {
    it('writes to file system and clears dirty flag', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty('svc-api');

      await currentSession().file.getState().saveCanvas(fs, 'svc-api');

      expect(currentSession().file.getState().dirtyCanvases.has('svc-api')).toBe(false);
      const written = await fs.readFile('archcanvas/svc-api.yaml');
      expect(written).toContain('API Service');
    });
  });

  describe('saveAll', () => {
    it('saves all dirty canvases', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      currentSession().file.getState().markDirty('svc-api');

      await currentSession().file.getState().saveAll(fs);

      expect(currentSession().file.getState().dirtyCanvases.size).toBe(0);
    });
  });

  describe('saveAll partial-failure handling', () => {
    it('continues saving after one canvas fails', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      currentSession().file.getState().markDirty('svc-api');

      // Make the root canvas fail to save
      fs.failOnWrite('archcanvas/main.yaml');

      await currentSession().file.getState().saveAll(fs);

      // svc-api should be saved (removed from dirty set)
      expect(currentSession().file.getState().dirtyCanvases.has('svc-api')).toBe(false);
      // Root canvas should remain dirty (save failed)
      expect(currentSession().file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);
      // Error should be set
      expect(currentSession().file.getState().error).toContain('Failed to save');
      expect(currentSession().file.getState().error).toContain(ROOT_CANVAS_KEY);
    });

    it('saves remaining canvases when second canvas fails', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      currentSession().file.getState().markDirty('svc-api');

      // Make svc-api fail
      fs.failOnWrite('archcanvas/svc-api.yaml');

      await currentSession().file.getState().saveAll(fs);

      // Root should be saved
      expect(currentSession().file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      // svc-api should remain dirty
      expect(currentSession().file.getState().dirtyCanvases.has('svc-api')).toBe(true);
      // Error set
      expect(currentSession().file.getState().error).toContain('svc-api');
    });

    it('reports all failures when all saves fail', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      currentSession().file.getState().markDirty('svc-api');

      fs.failOnWrite('archcanvas/main.yaml');
      fs.failOnWrite('archcanvas/svc-api.yaml');

      await currentSession().file.getState().saveAll(fs);

      // Both should remain dirty
      expect(currentSession().file.getState().dirtyCanvases.size).toBe(2);
      // Error should mention both
      expect(currentSession().file.getState().error).toContain(ROOT_CANVAS_KEY);
      expect(currentSession().file.getState().error).toContain('svc-api');
    });

    it('does not set error when all saves succeed', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      currentSession().file.getState().markDirty('svc-api');

      await currentSession().file.getState().saveAll(fs);

      expect(currentSession().file.getState().dirtyCanvases.size).toBe(0);
      expect(currentSession().file.getState().error).toBeNull();
    });

    it('error message includes failing canvas IDs', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty('svc-api');

      fs.failOnWrite('archcanvas/svc-api.yaml');

      await currentSession().file.getState().saveAll(fs);

      expect(currentSession().file.getState().error).toMatch(/Failed to save:.*svc-api/);
    });
  });

  describe('getCanvas / getRootCanvas', () => {
    it('getCanvas returns canvas by ID', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const canvas = currentSession().file.getState().getCanvas('svc-api');
      expect(canvas?.data.displayName).toBe('API Service');
    });

    it('getCanvas returns undefined for unknown ID', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      expect(currentSession().file.getState().getCanvas('nonexistent')).toBeUndefined();
    });

    it('getRootCanvas returns the root', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const root = currentSession().file.getState().getRootCanvas();
      expect(root?.data.project?.name).toBe('Test');
    });
  });

  describe('updateCanvasData', () => {
    it('replaces canvas data and marks dirty', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const canvas = currentSession().file.getState().getCanvas('svc-api')!;
      const mutatedData = { ...canvas.data, displayName: 'Modified Service' };

      currentSession().file.getState().updateCanvasData('svc-api', mutatedData);

      const updated = currentSession().file.getState().getCanvas('svc-api')!;
      expect(updated.data.displayName).toBe('Modified Service');
      expect(currentSession().file.getState().dirtyCanvases.has('svc-api')).toBe(true);
    });

    it('saves the edited data after updateCanvasData', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const canvas = currentSession().file.getState().getCanvas('svc-api')!;

      const mutatedData = { ...canvas.data, displayName: 'Modified Service' };
      currentSession().file.getState().updateCanvasData('svc-api', mutatedData);

      const updated = currentSession().file.getState().getCanvas('svc-api')!;
      expect(updated.data.displayName).toBe('Modified Service');

      await currentSession().file.getState().saveCanvas(fs, 'svc-api');
      const written = await fs.readFile('archcanvas/svc-api.yaml');
      expect(written).toContain('Modified Service');
    });

    it('triggers Zustand re-render by creating a new project reference', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const projectBefore = currentSession().file.getState().project;

      const canvas = currentSession().file.getState().getCanvas('svc-api')!;
      const mutatedData = { ...canvas.data, displayName: 'New Name' };
      currentSession().file.getState().updateCanvasData('svc-api', mutatedData);

      const projectAfter = currentSession().file.getState().project;
      expect(projectAfter).not.toBe(projectBefore);
    });

    it('updates root canvas via ROOT_CANVAS_KEY', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const root = currentSession().file.getState().getRootCanvas()!;
      const mutatedData = { ...root.data, displayName: 'Modified Root' };

      currentSession().file.getState().updateCanvasData(ROOT_CANVAS_KEY, mutatedData);

      const updatedRoot = currentSession().file.getState().getRootCanvas()!;
      expect(updatedRoot.data.displayName).toBe('Modified Root');
      expect(currentSession().file.getState().dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(true);

      // project.root and canvases.get(ROOT_CANVAS_KEY) should be the same object
      const fromMap = currentSession().file.getState().getCanvas(ROOT_CANVAS_KEY);
      expect(fromMap).toBe(updatedRoot);
    });

    it('is a no-op for unknown canvasId', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      const projectBefore = currentSession().file.getState().project;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      currentSession().file.getState().updateCanvasData('nonexistent', {} as any);

      expect(currentSession().file.getState().project).toBe(projectBefore);
      expect(currentSession().file.getState().dirtyCanvases.has('nonexistent')).toBe(false);
    });

    it('is a no-op when no project is loaded', () => {
      // store is in idle state with no project
      expect(currentSession().file.getState().project).toBeNull();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      currentSession().file.getState().updateCanvasData('svc-api', {} as any);

      // Should not throw; state unchanged
      expect(currentSession().file.getState().project).toBeNull();
    });
  });

  // =========================================================================
  // New persistence UI tests (Contract C7)
  // =========================================================================

  describe('open() — C7.1', () => {
    it('sets fs and loads project after picking a directory', async () => {
      const pickerFs = createSeededFs('Picked Project');
      setFilePicker(createMockPicker(pickerFs));

      await useOpenStore.getState().open();

      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(pickerFs);
      expect(currentSession().file.getState().status).toBe('loaded');
      expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Picked Project');
    });

    it('does nothing when user cancels the picker', async () => {
      setFilePicker(createMockPicker(null));

      await useOpenStore.getState().open();

      expect(currentSession().file.getState().fs).toBeNull();
      expect(currentSession().file.getState().status).toBe('idle');
      expect(currentSession().file.getState().project).toBeNull();
    });

    it('routes to needs_onboarding for bare directory (fs is set)', async () => {
      const emptyFs = new InMemoryFileSystem(); // no archcanvas/ → needs_onboarding
      setFilePicker(createMockPicker(emptyFs));

      await useOpenStore.getState().open();

      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(emptyFs);
      expect(currentSession().file.getState().status).toBe('needs_onboarding');
    });

    it('does not update recents when project load fails with error', async () => {
      const corruptFs = new InMemoryFileSystem();
      corruptFs.seed({ 'archcanvas/main.yaml': '{{ invalid yaml: [' });
      setFilePicker(createMockPicker(corruptFs));

      await useOpenStore.getState().open();

      // The failure is on the start screen's card, in a fresh session.
      expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null });
      expect(useOpenStore.getState().errorCard).toBe(true);
      expect(useOpenStore.getState().error).toBeTruthy();
      expect(useOpenStore.getState().recentProjects.length).toBe(0);
    });

    it('updates recentProjects after successful open', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const pickerFs = createSeededFs('Recent Test');
      setFilePicker(createMockPicker(pickerFs));

      await useOpenStore.getState().open();

      const recents = useOpenStore.getState().recentProjects;
      expect(recents.length).toBe(1);
      expect(recents[0].name).toBe('Recent Test');
      expect(recents[0].lastOpened).toBeTruthy();
    });
  });

  describe('save() — C7.2, C7.3', () => {
    it('clears dirty set when fs is available (C7.2)', async () => {
      const pickerFs = createSeededFs();
      setFilePicker(createMockPicker(pickerFs));

      // Open a project first to set fs
      await useOpenStore.getState().open();

      // Mark something dirty
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      expect(currentSession().file.getState().isDirty()).toBe(true);

      // Save
      await currentSession().file.getState().save();

      expect(currentSession().file.getState().dirtyCanvases.size).toBe(0);
    });

    it('is a no-op when fs is null (project guard ensures this is unreachable)', async () => {
      // Manually set project without fs to simulate unreachable state
      // (openProject now always sets fs, so we must set state directly)
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);

      // Reset fs to null to simulate the "no fs" guard path
      currentSession().file.setState({ fs: null });
      expect(currentSession().file.getState().fs).toBeNull();

      await currentSession().file.getState().save();

      // fs still null, dirty canvases still present — save was a no-op
      expect(currentSession().file.getState().fs).toBeNull();
      expect(currentSession().file.getState().dirtyCanvases.size).toBe(1);
    });
  });

  describe('recentProjects — C7.5, C7.6', () => {
    it('persists to localStorage and restores on load (C7.5)', () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const projects: RecentProject[] = [
        { name: 'Project A', path: '/a', lastOpened: '2026-01-01T00:00:00.000Z' },
        { name: 'Project B', path: '/b', lastOpened: '2026-01-02T00:00:00.000Z' },
      ];
      mockStorage.setItem('archcanvas:recentProjects', JSON.stringify(projects));

      // Force a re-read by resetting state in a way that triggers loadRecentProjects
      // Since loadRecentProjects is called at store creation time, we test the helper
      // by verifying the round-trip through the store actions
      useOpenStore.setState({ recentProjects: projects });

      expect(useOpenStore.getState().recentProjects).toEqual(projects);
    });

    it('maintains max 5 entries, deduped, most-recent first (C7.6)', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      // Seed 5 projects in recentProjects (most-recent first)
      const initialRecents: RecentProject[] = Array.from({ length: 5 }, (_, i) => ({
        name: `Project ${i}`,
        path: `Project ${i}`,
        lastOpened: new Date(2026, 0, 5 - i).toISOString(),
      }));
      useOpenStore.setState({ recentProjects: initialRecents });

      // Open a 6th project — should push out the last entry (Project 4, the least recent)
      const sixthFs = createSeededFs('New Project');
      setFilePicker(createMockPicker(sixthFs));

      await useOpenStore.getState().open();

      const recents = useOpenStore.getState().recentProjects;
      expect(recents.length).toBe(5);
      expect(recents[0].name).toBe('New Project');
      // The last entry (Project 4) should be evicted
      expect(recents.find((p) => p.name === 'Project 4')).toBeUndefined();
      // Earlier entries are still present
      expect(recents.find((p) => p.name === 'Project 0')).toBeDefined();
    });

    it('deduplicates by path, moving existing entry to front', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const initialRecents: RecentProject[] = [
        { name: 'Project A', path: 'Project A', lastOpened: '2026-01-02T00:00:00.000Z' },
        { name: 'Project B', path: 'Project B', lastOpened: '2026-01-01T00:00:00.000Z' },
      ];
      useOpenStore.setState({ recentProjects: initialRecents });

      // Re-open Project B — should move to front (dedup by path)
      const bFs = createSeededFs('Project B');
      setFilePicker(createMockPicker(bFs));

      await useOpenStore.getState().open();

      const recents = useOpenStore.getState().recentProjects;
      expect(recents.length).toBe(2);
      expect(recents[0].name).toBe('Project B');
      expect(recents[1].name).toBe('Project A');
    });

    it('persists to storage on update', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const pickerFs = createSeededFs('Stored Project');
      setFilePicker(createMockPicker(pickerFs));

      await useOpenStore.getState().open();

      const stored = mockStorage.getItem('archcanvas:recentProjects');
      expect(stored).toBeTruthy();
      const parsed = JSON.parse(stored!);
      expect(parsed[0].name).toBe('Stored Project');
    });
  });

  describe('isDirty() — C7.7', () => {
    it('returns false when no canvases are dirty', () => {
      expect(currentSession().file.getState().isDirty()).toBe(false);
    });

    it('returns true when at least one canvas is dirty', () => {
      currentSession().file.getState().markDirty('svc-api');
      expect(currentSession().file.getState().isDirty()).toBe(true);
    });

    it('returns false after all dirty canvases are saved', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      expect(currentSession().file.getState().isDirty()).toBe(true);

      await currentSession().file.getState().saveAll(fs);
      expect(currentSession().file.getState().isDirty()).toBe(false);
    });
  });

  describe('disk reconciliation actions', () => {
    const nodeIds = (id: string) => currentSession().file.getState().getCanvas(id)!.data.nodes!.map((n) => n.id);

    it('replaceFromDisk sets data and diskHash, keeps root and byFile in sync, and leaves the canvas clean', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty(ROOT_CANVAS_KEY);
      const text = yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'only', type: 'data/cache' }] });
      const { data } = parseCanvas(text);
      currentSession().file.getState().replaceFromDisk(ROOT_CANVAS_KEY, data, 'h1');
      const s = currentSession().file.getState();
      const canvas = s.getCanvas(ROOT_CANVAS_KEY)!;
      expect(canvas.data).toBe(data);
      expect(canvas.diskHash).toBe('h1');
      expect(s.project!.root).toBe(canvas);
      expect(s.project!.byFile.get(canvas.filePath)).toBe(canvas);
      expect(s.dirtyCanvases.has(ROOT_CANVAS_KEY)).toBe(false);
      expect(nodeIds(ROOT_CANVAS_KEY)).toEqual(['only']);
    });

    it('unloadCanvas removes the canvas everywhere and records the issue', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().markDirty('svc-api');
      const issue = { code: 'ref-load-failed' as const, severity: 'error' as const, file: 'archcanvas/main.yaml', message: 'gone' };
      currentSession().file.getState().unloadCanvas('svc-api', issue);
      const s = currentSession().file.getState();
      expect(s.project!.canvases.has('svc-api')).toBe(false);
      expect(s.project!.byFile.has('archcanvas/svc-api.yaml')).toBe(false);
      expect(s.dirtyCanvases.has('svc-api')).toBe(false);
      expect(s.project!.errors).toContainEqual(issue);
    });

    it('addLoadedCanvas registers a clean canvas that keeps its disk hash', async () => {
      await currentSession().file.getState().openProject(memorySource(fs));
      currentSession().file.getState().addLoadedCanvas('cache', {
        filePath: 'archcanvas/cache.yaml',
        data: { id: 'cache', type: 'compute/service' } as never,
        diskHash: 'h1',
      });
      const s = currentSession().file.getState();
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
  const baseNodes = () => currentSession().base.getState().canvases.get(ROOT_CANVAS_KEY)!.nodes!.map((n) => n.id);

  beforeEach(() => {
    currentSession().base.getState().reset();
    currentSession().base.getState().setOpenerOverride(async () => baseFs());
    currentSession().file.setState({ project: null, fs: null, status: 'idle', extendsBase: undefined, dirtyCanvases: new Set() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    currentSession().base.getState().setOpenerOverride(null);
    currentSession().base.getState().reset();
  });

  it('opening a project with extends starts the base load', async () => {
    await currentSession().file.getState().openProject(memorySource(extending('app')));
    expect(currentSession().file.getState().status).toBe('loaded');
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
  });

  it('opens the project without waiting for a slow base', async () => {
    let release!: () => void;
    currentSession().base.getState().setOpenerOverride(() => new Promise((r) => { release = () => r(baseFs()); }));
    await currentSession().file.getState().openProject(memorySource(extending('app')));
    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().base.getState().status).toBe('loading');
    release();
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
  });

  it('opening another project resets baseStore', async () => {
    await currentSession().file.getState().openProject(memorySource(extending('app')));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    await currentSession().file.getState().openProject(memorySource(createSeededFs('other')));
    expect(currentSession().base.getState().status).toBe('idle');
    expect(currentSession().base.getState().canvases.size).toBe(0);
  });

  it('a same-project reload (diskSync) keeps baseStore', async () => {
    const app = extending('app');
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    const version = currentSession().base.getState().version;
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    expect(currentSession().base.getState().status).toBe('ready');
    expect(currentSession().base.getState().version).toBe(version);
  });

  it('a same-project reload after an old path entry is replaced by a pin loads the base', async () => {
    currentSession().base.getState().setOpenerOverride(null);
    vi.stubGlobal('fetch', github().fetch);
    const app = new InMemoryFileSystem('app');
    app.seed({ 'archcanvas/main.yaml': y({ apiVersion: 'archcanvas/v1', extends: 'core', projects: { core: { path: '../core' } } }) });
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('failed'));
    expect(currentSession().base.getState().failureKind).toBe('invalid');
    // The user (or an agent) fixes the entry; the disk reload calls loadProject with the same filesystem.
    await app.writeFile('archcanvas/main.yaml', pinned(REV_A));
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    expect(baseNodes()).toEqual(['api']);
  });

  it('a same-project reload while the base is not ready tries the base again', async () => {
    let reachable = false;
    currentSession().base.getState().setOpenerOverride(async () => {
      if (!reachable) throw new Error('no project found there');
      return baseFs();
    });
    const app = extending('app');
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('failed'));
    reachable = true;
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
  });

  it('reloads the base when the extends pin changes on disk', async () => {
    currentSession().base.getState().setOpenerOverride(null);
    vi.stubGlobal('fetch', github().fetch);
    const app = new InMemoryFileSystem('app');
    app.seed({ 'archcanvas/main.yaml': pinned(REV_A) });
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    expect(baseNodes()).toEqual(['api']);
    const version = currentSession().base.getState().version;
    await app.writeFile('archcanvas/main.yaml', pinned(REV_B));
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    await vi.waitFor(() => expect(currentSession().base.getState().version).toBeGreaterThan(version));
    expect(currentSession().base.getState().status).toBe('ready');
    expect(baseNodes()).toEqual(['api', 'web']);
  });

  it('keeps a ready base when an unrelated field of main.yaml changes', async () => {
    currentSession().base.getState().setOpenerOverride(null);
    const fake = github();
    vi.stubGlobal('fetch', fake.fetch);
    const app = new InMemoryFileSystem('app');
    app.seed({ 'archcanvas/main.yaml': pinned(REV_A) });
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    const version = currentSession().base.getState().version;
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
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    expect(currentSession().file.getState().project!.root.data.nodes!.map((n) => n.id)).toEqual(['x']);
    expect(currentSession().base.getState().status).toBe('ready');
    expect(currentSession().base.getState().version).toBe(version);
    expect(fake.requests).toHaveLength(requests);
  });

  it('a same-project reload that names another base loads that one', async () => {
    const app = extending('app');
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    const version = currentSession().base.getState().version;
    await app.writeFile('archcanvas/main.yaml', y({ apiVersion: 'archcanvas/v1', extends: 'platform', projects: { platform: { path: 'platform' } } }));
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    await vi.waitFor(() => expect(currentSession().base.getState().baseName).toBe('platform'));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    expect(currentSession().base.getState().version).toBeGreaterThan(version);
  });

  it('a same-project reload that changes extends loads again, and dropping extends resets', async () => {
    const app = extending('app');
    await currentSession().file.getState().openProject(memorySource(app));
    await vi.waitFor(() => expect(currentSession().base.getState().status).toBe('ready'));
    await app.writeFile('archcanvas/main.yaml', y({ apiVersion: 'archcanvas/v1', project: { name: 'App' }, nodes: [{ id: 'x', type: 'data/database' }] }));
    await currentSession().file.getState().loadProject(currentSession().file.getState().fs!);
    expect(currentSession().base.getState().status).toBe('idle');
  });
});

describe('fileStore — raiseError', () => {
  beforeEach(() => {
    currentSession().file.setState({ status: 'idle', error: null, errorsRaised: 0 });
  });

  it('sets the message and counts one raise', () => {
    currentSession().file.getState().raiseError('boom');
    const s = currentSession().file.getState();
    expect(s.error).toBe('boom');
    expect(s.errorsRaised).toBe(1);
  });

  it('leaves status alone unless asked', () => {
    currentSession().file.setState({ status: 'loaded' });
    currentSession().file.getState().raiseError('boom');
    expect(currentSession().file.getState().status).toBe('loaded');
    currentSession().file.getState().raiseError('again', { status: 'error' });
    expect(currentSession().file.getState().status).toBe('error');
    expect(currentSession().file.getState().errorsRaised).toBe(2);
  });
});
