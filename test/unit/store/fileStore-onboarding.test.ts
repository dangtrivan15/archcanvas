import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useOpenStore, setFilePicker, setLocalStorage } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FilePicker } from '@/platform/filePicker';
import { serializeCanvas } from '@/storage/yamlCodec';
import { localFolderSource, memorySource, NOT_A_PROJECT_TEXT } from '@/platform/projectSource';
import { isProjectManifest } from '@/core/projectFolder';
import type { GatedFileSystem } from '@/platform/writeGate';
import { currentSession } from '@/shell/currentSession';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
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

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('fileStore — onboarding', () => {
  beforeEach(() => {
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
      projectPath: null,
    });
    useOpenStore.setState({ recentProjects: [] });

    setFilePicker(null);
    setLocalStorage(null);
  });

  afterEach(() => {
    setFilePicker(null);
    setLocalStorage(null);
  });

  // =========================================================================
  // openProject — needs_onboarding detection
  // =========================================================================

  describe('openProject — needs_onboarding detection', () => {
    it('sets needs_onboarding when archcanvas/ does not exist', async () => {
      const fs = new InMemoryFileSystem('bare-project');
      // No files at all — bare directory

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
      expect(currentSession().file.getState().error).toBeNull();
    });

    it('sets needs_onboarding when archcanvas/ exists but main.yaml does not', async () => {
      const fs = new InMemoryFileSystem('partial-project');
      fs.seed({
        'archcanvas/other.yaml': 'id: other',
      });

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
    });

    it('sets needs_onboarding when main.yaml is empty', async () => {
      const fs = new InMemoryFileSystem('empty-yaml');
      fs.seed({
        'archcanvas/main.yaml': '',
      });

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
    });

    it('sets needs_onboarding when main.yaml is whitespace-only', async () => {
      const fs = new InMemoryFileSystem('whitespace-yaml');
      fs.seed({
        'archcanvas/main.yaml': '   \n  \n  ',
      });

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
    });

    it('sets needs_onboarding when main.yaml is valid but canvas is empty', async () => {
      const fs = new InMemoryFileSystem('empty-canvas');
      fs.seed({
        'archcanvas/main.yaml': yamlOf({
          apiVersion: 'archcanvas/v1',
          project: { name: 'EmptyCanvas', description: 'Has metadata but no content' },
          nodes: [],
          edges: [],
          entities: [],
        }),
      });

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
    });

    it('loads, not onboarding, when a root with no entries extends another project', async () => {
      // A root that only extends, or only sets trustLevels/default, is not empty:
      // onboarding would overwrite main.yaml and drop `extends`.
      const content = 'apiVersion: archcanvas/v1\nextends: app\nprojects: { app: { path: ../base } }\ntrustLevels: [low, high]\n';
      const fs = new InMemoryFileSystem('root-only-extension');
      fs.seed({ 'archcanvas/main.yaml': content });

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('loaded');
      expect(currentSession().file.getState().extendsBase).toBe('app');
      expect(await fs.readFile('archcanvas/main.yaml')).toBe(content);
    });

    it('loads normally with valid main.yaml (existing behavior preserved)', async () => {
      const fs = createSeededFs('Valid Project');

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('loaded');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
      expect(currentSession().file.getState().project).not.toBeNull();
      expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Valid Project');
    });

    it('sets error status on corrupt YAML (existing behavior preserved)', async () => {
      const fs = new InMemoryFileSystem('corrupt-project');
      fs.seed({
        'archcanvas/main.yaml': '{{ invalid yaml: [',
      });

      await currentSession().file.getState().openProject(memorySource(fs));

      expect(currentSession().file.getState().status).toBe('error');
      expect(currentSession().file.getState().error).toBeTruthy();
    });

    it('sets fs in the same set() call as status for loaded path', async () => {
      const fs = createSeededFs('Loaded');

      await currentSession().file.getState().openProject(memorySource(fs));

      // fs should be set after loaded
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(fs);
      expect(currentSession().file.getState().status).toBe('loaded');
    });
  });

  // =========================================================================
  // completeOnboarding
  // =========================================================================

  describe('completeOnboarding', () => {
    it('blank: writes main.yaml, loads project, status is loaded', async () => {
      const fs = new InMemoryFileSystem('MyProject');
      // Simulate needs_onboarding state: fs set, no archcanvas/
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      expect(currentSession().file.getState().status).toBe('loaded');
      expect(currentSession().file.getState().project).not.toBeNull();
      expect(currentSession().file.getState().project?.root.data.project?.name).toBe('MyProject');

      // Verify file was written
      const content = await fs.readFile('archcanvas/main.yaml');
      expect(content).toContain('MyProject');
    });

    it('blank: description is empty string', async () => {
      const fs = new InMemoryFileSystem('BlankProject');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      const root = currentSession().file.getState().project?.root;
      expect(root?.data.project?.description).toBe('');
    });

    it('blank: the main.yaml it writes carries the project marker', async () => {
      const fs = new InMemoryFileSystem('Marked');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      const text = await fs.readFile('archcanvas/main.yaml');
      expect(isProjectManifest(text)).toBe(true);
      expect(text.startsWith('apiVersion: archcanvas/v1\n')).toBe(true);
    });

    it('template: a foreign main.yaml that appears while the wizard is open is left alone', async () => {
      const fs = new InMemoryFileSystem('Raced');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });
      const foreign = 'name: someone-elses\nkind: other\n';
      fs.seed({ 'archcanvas/main.yaml': foreign });
      const template = (await import('@/core/templates/loader')).getTemplateById('microservices')!;

      await useOpenStore.getState().completeOnboarding('template', template);

      expect(await fs.readFile('archcanvas/main.yaml')).toBe(foreign);
      // The refusal is on the start screen's card, in a fresh session.
      expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null });
      expect(useOpenStore.getState()).toMatchObject({ error: NOT_A_PROJECT_TEXT, errorCard: true });
    });

    it.each(['blank', 'agent'] as const)('%s: a foreign main.yaml is left alone, with the error on the start screen', async (type) => {
      const fs = new InMemoryFileSystem('Raced');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });
      const foreign = 'name: someone-elses\n';
      fs.seed({ 'archcanvas/main.yaml': foreign });

      await useOpenStore.getState().completeOnboarding(type);

      expect(await fs.readFile('archcanvas/main.yaml')).toBe(foreign);
      // The refusal is on the start screen's card, in a fresh session.
      expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null });
      expect(useOpenStore.getState()).toMatchObject({ error: NOT_A_PROJECT_TEXT, errorCard: true });
    });

    it('template: replaces a marked, empty-canvas main.yaml as before', async () => {
      const fs = new InMemoryFileSystem('Empty');
      fs.seed({ 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nproject:\n  name: Empty\n' });
      currentSession().file.setState({ fs, status: 'needs_onboarding' });
      const template = (await import('@/core/templates/loader')).getTemplateById('microservices')!;

      await useOpenStore.getState().completeOnboarding('template', template);

      expect(currentSession().file.getState().status).toBe('loaded');
      expect((currentSession().file.getState().project?.root.data.nodes ?? []).length).toBeGreaterThan(0);
    });

    it("'agent' writes a blank main.yaml when none exists", async () => {
      const fs = new InMemoryFileSystem('AgentProject');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('agent');

      expect(currentSession().file.getState().status).toBe('loaded');
      const root = currentSession().file.getState().project?.root;
      expect(root?.data.nodes ?? []).toHaveLength(0);
      expect(root?.data.project?.name).toBe(fs.getName());
    });

    it("'agent' loads an existing main.yaml without rewriting it", async () => {
      const fs = new InMemoryFileSystem('AgentExisting');
      const content = yamlOf({
        apiVersion: 'archcanvas/v1',
        project: { name: 'AgentExisting' },
        nodes: [{ id: 'agent-made', type: 'compute/service' }],
      });
      fs.seed({ 'archcanvas/main.yaml': content });
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('agent');

      expect(currentSession().file.getState().status).toBe('loaded');
      expect(await fs.readFile('archcanvas/main.yaml')).toBe(content);
      const ids = (currentSession().file.getState().project?.root.data.nodes ?? []).map((n) => n.id);
      expect(ids).toContain('agent-made');
    });

    for (const type of ['blank', 'agent'] as const) {
      for (const [label, empty] of [['empty', ''], ['whitespace-only', '\n']] as const) {
        it(`'${type}' writes a blank canvas over an ${label} main.yaml`, async () => {
          const fs = new InMemoryFileSystem('EmptyMain');
          fs.seed({ 'archcanvas/main.yaml': empty });
          currentSession().file.setState({ fs, status: 'needs_onboarding' });

          await useOpenStore.getState().completeOnboarding(type);

          expect(currentSession().file.getState().status).toBe('loaded');
          const content = await fs.readFile('archcanvas/main.yaml');
          expect(content.trim()).not.toBe('');
          expect(currentSession().file.getState().project?.root.data.project?.name).toBe('EmptyMain');
          expect(currentSession().file.getState().project?.root.data.nodes ?? []).toHaveLength(0);
        });
      }
    }

    it("'blank' never overwrites an existing main.yaml", async () => {
      const fs = new InMemoryFileSystem('BlankExisting');
      const content = yamlOf({
        apiVersion: 'archcanvas/v1',
        project: { name: 'BlankExisting' },
        nodes: [{ id: 'agent-made', type: 'compute/service' }],
      });
      fs.seed({ 'archcanvas/main.yaml': content });
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      expect(await fs.readFile('archcanvas/main.yaml')).toBe(content);
      const ids = (currentSession().file.getState().project?.root.data.nodes ?? []).map((n) => n.id);
      expect(ids).toContain('agent-made');
    });

    it('blank: does NOT re-trigger needs_onboarding (bypasses empty-canvas check)', async () => {
      const fs = new InMemoryFileSystem('BlankBypass');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      // completeOnboarding uses _loadAndDisplay, not openProject,
      // so the empty-canvas check is bypassed and status is 'loaded'
      expect(currentSession().file.getState().status).toBe('loaded');
    });

    it('creates archcanvas directory if it does not exist', async () => {
      const fs = new InMemoryFileSystem('NewDir');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      // Verify main.yaml was created (which means mkdir was called)
      const exists = await fs.exists('archcanvas/main.yaml');
      expect(exists).toBe(true);
    });

    it('does not create archcanvas/.gitignore', async () => {
      const fs = new InMemoryFileSystem('NewDir');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      expect(await fs.exists('archcanvas/.gitignore')).toBe(false);
    });

    it('does not fail if archcanvas already exists', async () => {
      const fs = new InMemoryFileSystem('ExistingDir');
      fs.seed({ 'archcanvas/other.yaml': 'id: other' });
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      expect(currentSession().file.getState().status).toBe('loaded');
    });
  });

  // =========================================================================
  // open() — routes to needs_onboarding
  // =========================================================================

  describe('open() — onboarding flow', () => {
    it('routes to needs_onboarding for bare directory (not error)', async () => {
      const bareFs = new InMemoryFileSystem('BareOpen');
      setFilePicker(createMockPicker(bareFs));

      await useOpenStore.getState().open();

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(bareFs);
      // Should NOT be error status
      expect(currentSession().file.getState().error).toBeNull();
    });

    it('does not update recents on needs_onboarding', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const bareFs = new InMemoryFileSystem('Bare');
      setFilePicker(createMockPicker(bareFs));

      await useOpenStore.getState().open();

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect(useOpenStore.getState().recentProjects.length).toBe(0);
    });

    it('updates recents on successful load', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const seededFs = createSeededFs('RecentProject');
      setFilePicker(createMockPicker(seededFs));

      await useOpenStore.getState().open();

      expect(currentSession().file.getState().status).toBe('loaded');
      expect(useOpenStore.getState().recentProjects.length).toBe(1);
      expect(useOpenStore.getState().recentProjects[0].name).toBe('RecentProject');
    });
  });

  // =========================================================================
  // Recents: updated after completeOnboarding but not after needs_onboarding
  // =========================================================================

  describe('recents — onboarding lifecycle', () => {
    it('recents NOT updated after needs_onboarding status', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const bareFs = new InMemoryFileSystem('NoRecent');
      await currentSession().file.getState().openProject(memorySource(bareFs));

      expect(currentSession().file.getState().status).toBe('needs_onboarding');
      expect(useOpenStore.getState().recentProjects.length).toBe(0);
    });

    it('recents updated after completeOnboarding', async () => {
      const mockStorage = createMockStorage();
      setLocalStorage(mockStorage);

      const fs = new InMemoryFileSystem('OnboardedProject');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      expect(currentSession().file.getState().status).toBe('loaded');
      const recents = useOpenStore.getState().recentProjects;
      expect(recents.length).toBe(1);
      expect(recents[0].name).toBe('OnboardedProject');
    });
  });

  // =========================================================================
  // projectPath — plumbing
  // =========================================================================

  describe('projectPath', () => {
    it('is null initially', () => {
      expect(currentSession().file.getState().projectPath).toBeNull();
    });

    it('openProject does NOT overwrite projectPath for InMemoryFileSystem (getPath returns null)', async () => {
      // Manually set a projectPath first
      currentSession().file.setState({ projectPath: '/manually/set/path' });

      const fs = createSeededFs('Test');
      await currentSession().file.getState().openProject(memorySource(fs));

      // InMemoryFileSystem.getPath() returns null, so projectPath should be preserved
      expect(currentSession().file.getState().projectPath).toBe('/manually/set/path');
    });

    it('completeOnboarding (blank) does NOT set projectPath', async () => {
      const fs = new InMemoryFileSystem('BlankProject');
      currentSession().file.setState({ fs, status: 'needs_onboarding' });

      await useOpenStore.getState().completeOnboarding('blank');

      expect(currentSession().file.getState().projectPath).toBeNull();
    });
  });

  // =========================================================================
  // One project per tab
  // =========================================================================

  describe('one project per tab', () => {
    it('open() proceeds normally when fs is null', async () => {
      const seededFs = createSeededFs('Normal');
      setFilePicker(createMockPicker(seededFs));

      await useOpenStore.getState().open();

      expect(currentSession().file.getState().status).toBe('loaded');
    });
  });
});
