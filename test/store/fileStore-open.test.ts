import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useOpenStore, setFilePicker, setLocalStorage, registerCopyPicker, setSnapshotStore, COPY_GONE_TEXT, COPY_NO_SPACE_TEXT, COPY_PRIVATE_WINDOW_TEXT, type RecentProject } from '@/shell/openStore';
import { useUiStore } from '@/store/uiStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import type { FilePicker } from '@/platform/filePicker';
import { serializeCanvas } from '@/storage/yamlCodec';
import {
  localFolderSource,
  memorySource,
  NO_PROJECT_TEXT,
  NOT_A_PROJECT_TEXT,
  PROJECT_FOLDER_PICKED_TEXT,
  snapshotSource,
} from '@/platform/projectSource';
import {
  createSnapshotStore,
  memorySnapshotRoot,
  opfsSnapshotRoot,
  type CopyMeta,
  type MetaStore,
  type SnapshotStore,
} from '@/shell/snapshot';
import { pick } from '../shell/snapshot/pickedFiles';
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
      nodes: [{ id: 'svc-api', type: 'compute/service' }],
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

describe('fileStore.open()', () => {
  beforeEach(() => {
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
    });
    useOpenStore.setState({ recentProjects: [], error: null, errorCard: false });
    setFilePicker(null);
    setLocalStorage(null);
  });

  afterEach(() => {
    setFilePicker(null);
    setLocalStorage(null);
  });

  it('does nothing when user cancels the picker', async () => {
    setFilePicker(createMockPicker(null));

    await useOpenStore.getState().open();

    expect(currentSession().file.getState().fs).toBeNull();
    expect(currentSession().file.getState().status).toBe('idle');
    expect(currentSession().file.getState().project).toBeNull();
  });

  it('routes to needs_onboarding when archcanvas/ does not exist (no scaffolding)', async () => {
    const emptyFs = new InMemoryFileSystem('NewProject');
    setFilePicker(createMockPicker(emptyFs));

    await useOpenStore.getState().open();

    // Should NOT scaffold — that's now completeOnboarding's job
    const exists = await emptyFs.exists('archcanvas/main.yaml');
    expect(exists).toBe(false);

    // Should route to needs_onboarding so the wizard can handle setup
    expect(currentSession().file.getState().status).toBe('needs_onboarding');
    expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(emptyFs);
  });

  it('opens existing project when archcanvas/main.yaml already exists', async () => {
    const mockStorage = createMockStorage();
    setLocalStorage(mockStorage);

    const existingFs = createSeededFs('Existing Project');
    setFilePicker(createMockPicker(existingFs));

    await useOpenStore.getState().open();

    // Should have loaded the existing project (not overwritten it)
    expect(currentSession().file.getState().status).toBe('loaded');
    expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(existingFs);
    expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Existing Project');

    // Recents should be updated after a successful load
    expect(useOpenStore.getState().recentProjects.length).toBe(1);
    expect(useOpenStore.getState().recentProjects[0].name).toBe('Existing Project');
  });

  it('does not overwrite existing archcanvas/main.yaml', async () => {
    const existingFs = createSeededFs('Existing Project');
    const originalContent = await existingFs.readFile('archcanvas/main.yaml');
    setFilePicker(createMockPicker(existingFs));

    await useOpenStore.getState().open();

    // File content should be unchanged
    const currentContent = await existingFs.readFile('archcanvas/main.yaml');
    expect(currentContent).toBe(originalContent);
  });

  describe('the project marker', () => {
    const FOREIGN = 'apiVersion: v1\nkind: ConfigMap\n';

    it('refuses a folder whose archcanvas/main.yaml is someone else\'s file: no onboarding, file untouched', async () => {
      const fs = new InMemoryFileSystem('Deploy');
      fs.seed({ 'archcanvas/main.yaml': FOREIGN });
      await currentSession().file.getState().openProject(localFolderSource(fs));
      const s = currentSession().file.getState();
      expect(s.status).toBe('error');
      expect(s.error).toBe(NOT_A_PROJECT_TEXT);
      expect(await fs.readFile('archcanvas/main.yaml')).toBe(FOREIGN);
    });

    it('gives a read-only source the same message', async () => {
      const fs = new InMemoryFileSystem('Deploy');
      fs.seed({ 'archcanvas/main.yaml': FOREIGN });
      await currentSession().file.getState().openProject(snapshotSource(fs, 'Deploy', 'copied'));
      expect(currentSession().file.getState().status).toBe('error');
      expect(currentSession().file.getState().error).toBe(NOT_A_PROJECT_TEXT);
    });

    it('loads a marked main.yaml with nodes', async () => {
      await currentSession().file.getState().openProject(memorySource(createSeededFs('Marked')));
      expect(currentSession().file.getState().status).toBe('loaded');
    });

    describe("the project's own archcanvas folder, picked by mistake", () => {
      const inner = () => {
        const fs = new InMemoryFileSystem('archcanvas');
        fs.seed({
          'main.yaml': yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [{ id: 'a', type: 'compute/service' }] }),
          'svc.yaml': 'nodes: []\n',
        });
        return fs;
      };

      it('is refused, naming the folder to open, and nothing is written', async () => {
        const fs = inner();
        const before = fs.getAll();
        const writes = vi.spyOn(fs, 'writeFile');
        const mkdirs = vi.spyOn(fs, 'mkdir');
        await currentSession().file.getState().openProject(localFolderSource(fs));
        const s = currentSession().file.getState();
        expect(s.status).toBe('error');
        expect(s.error).toBe(PROJECT_FOLDER_PICKED_TEXT);
        expect(writes).not.toHaveBeenCalled();
        expect(mkdirs).not.toHaveBeenCalled();
        expect(fs.getAll()).toEqual(before);
      });

      it('gives a read-only source the same message', async () => {
        await currentSession().file.getState().openProject(snapshotSource(inner(), 'archcanvas', 'copied'));
        expect(currentSession().file.getState().error).toBe(PROJECT_FOLDER_PICKED_TEXT);
      });

      it('a main.yaml without the marker at the top of a folder is not taken for one', async () => {
        const fs = new InMemoryFileSystem('Deploy');
        fs.seed({ 'main.yaml': FOREIGN });
        await currentSession().file.getState().openProject(localFolderSource(fs));
        expect(currentSession().file.getState().status).toBe('needs_onboarding');
      });
    });
  });

  it('does not update recents on needs_onboarding (recents set during completeOnboarding)', async () => {
    const mockStorage = createMockStorage();
    setLocalStorage(mockStorage);

    const emptyFs = new InMemoryFileSystem('NewProject');
    setFilePicker(createMockPicker(emptyFs));

    await useOpenStore.getState().open();

    // Recents should NOT be updated yet — that happens in completeOnboarding
    expect(useOpenStore.getState().recentProjects.length).toBe(0);
  });

  it('sets fs after picking a directory (even for needs_onboarding)', async () => {
    const emptyFs = new InMemoryFileSystem('NewProject');
    setFilePicker(createMockPicker(emptyFs));

    await useOpenStore.getState().open();

    expect((currentSession().file.getState().fs as GatedFileSystem).inner).toBe(emptyFs);
  });

  it('dirty canvases remain unchanged on needs_onboarding (no project loaded)', async () => {
    currentSession().file.setState({ dirtyCanvases: new Set(['old-canvas']) });

    const emptyFs = new InMemoryFileSystem('NewProject');
    setFilePicker(createMockPicker(emptyFs));

    await useOpenStore.getState().open();

    // needs_onboarding doesn't clear dirty canvases (no project load happened)
    expect(currentSession().file.getState().status).toBe('needs_onboarding');
  });

  it('clears dirty canvases when opening existing project', async () => {
    currentSession().file.setState({ dirtyCanvases: new Set(['old-canvas']) });

    const existingFs = createSeededFs('Existing');
    setFilePicker(createMockPicker(existingFs));

    await useOpenStore.getState().open();

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().file.getState().dirtyCanvases.size).toBe(0);
  });

  describe('with a project already open', () => {
    let mockWindowOpen: ReturnType<typeof vi.fn>;
    let restore: () => void;
    const storeHandle = vi.fn().mockResolvedValue(undefined);
    const removeHandle = vi.fn().mockResolvedValue(undefined);

    beforeEach(async () => {
      await currentSession().file.getState().openProject(memorySource(createSeededFs('Existing')));
      mockWindowOpen = vi.fn().mockReturnValue({});
      const origOpen = globalThis.window?.open;
      const origLocation = Object.getOwnPropertyDescriptor(globalThis.window, 'location');
      Object.defineProperty(globalThis.window, 'open', { value: mockWindowOpen, writable: true });
      Object.defineProperty(globalThis.window, 'location', {
        value: { origin: 'http://localhost:5173', pathname: '/' },
        writable: true,
        configurable: true,
      });
      storeHandle.mockClear();
      removeHandle.mockClear();
      vi.doMock('@/platform/handleStore', () => ({ storeHandle, removeHandle }));
      restore = () => {
        if (origOpen) Object.defineProperty(globalThis.window, 'open', { value: origOpen, writable: true });
        if (origLocation) Object.defineProperty(globalThis.window, 'location', origLocation);
        vi.doUnmock('@/platform/handleStore');
      };
    });

    afterEach(() => restore());

    it('asks for the folder in this tab, where the click is, and hands it to a new tab', async () => {
      const handle = { name: 'next-project' };
      setFilePicker({ pickDirectory: vi.fn().mockResolvedValue(memorySource({ getRootHandle: () => handle } as never, 'proj')) });

      await useOpenStore.getState().open();

      expect(storeHandle).toHaveBeenCalledTimes(1);
      const [key, stored] = storeHandle.mock.calls[0];
      expect(key).toMatch(/^open:/);
      expect(stored).toBe(handle);
      expect(mockWindowOpen).toHaveBeenCalledWith(`http://localhost:5173/?open=${encodeURIComponent(key)}`, '_blank');
      // This tab keeps its project.
      expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Existing');
      expect(currentSession().file.getState().status).toBe('loaded');
    });

    it('forgets the folder and says so when the browser blocks the new tab', async () => {
      mockWindowOpen.mockReturnValue(null);
      setFilePicker({ pickDirectory: vi.fn().mockResolvedValue(memorySource({ getRootHandle: () => ({ name: 'next' }) } as never, 'next')) });

      await useOpenStore.getState().open();

      expect(removeHandle).toHaveBeenCalledWith(storeHandle.mock.calls[0][0]);
      expect(useOpenStore.getState().error).toBe('The browser blocked the new tab. Allow pop-ups for this site, then use Open… again.');
      expect(currentSession().file.getState().status).toBe('loaded');
    });

    it('clears the last failure when Open… is used again', async () => {
      useOpenStore.setState({ error: "Couldn't open the folder: earlier" });
      setFilePicker(createMockPicker(null));
      await useOpenStore.getState().open();
      expect(useOpenStore.getState().error).toBeNull();
    });

    it('keeps its project and reports a failure in a banner, not the start screen', async () => {
      setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('Storage is full.')) });
      await useOpenStore.getState().open();
      expect(currentSession().file.getState().status).toBe('loaded');
      expect(useOpenStore.getState().error).toBe("Couldn't open the folder: Storage is full.");
      expect(mockWindowOpen).not.toHaveBeenCalled();
    });

    it('opens no tab when the user cancels', async () => {
      setFilePicker(createMockPicker(null));
      await useOpenStore.getState().open();
      expect(storeHandle).not.toHaveBeenCalled();
      expect(mockWindowOpen).not.toHaveBeenCalled();
    });
  });

  it('a save that succeeds clears the last failure', async () => {
    const fs = createSeededFs('Saved');
    await currentSession().file.getState().openProject(memorySource(fs));
    currentSession().file.setState({ error: 'Failed to save: __root__: disk full' });
    await currentSession().file.getState().saveAll(fs);
    expect(currentSession().file.getState().error).toBeNull();
  });

  it('opening a project clears an earlier failure', async () => {
    currentSession().file.setState({ error: 'Failed to save: __root__: disk full' });
    await currentSession().file.getState().openProject(memorySource(createSeededFs('Next')));
    expect(currentSession().file.getState().error).toBeNull();
  });

  it('reports a picker failure instead of taking it for a cancel', async () => {
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('The folder is not allowed.')) });

    await useOpenStore.getState().open();

    // A failure to reach a project is the page's: the session's status stays as it was.
    expect(currentSession().file.getState().status).toBe('idle');
    expect(useOpenStore.getState().error).toBe("Couldn't open the folder: The folder is not allowed.");
  });

  it('leaves a failure after an app update to the update notice', async () => {
    useUiStore.setState({ appUpdated: true });
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new TypeError('Failed to fetch dynamically imported module')) });

    await useOpenStore.getState().open();

    expect(currentSession().file.getState().status).toBe('idle');
    expect(useOpenStore.getState().error).toBeNull();
    useUiStore.setState({ appUpdated: false });
  });
});

// ---------------------------------------------------------------------------
// fileStore.open() — directory picker unsupported guard (non-Chromium web)
// ---------------------------------------------------------------------------

describe('fileStore.open() — directory picker unsupported guard', () => {
  const originalPickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showDirectoryPicker');

  beforeEach(() => {
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
    });
    useOpenStore.setState({ recentProjects: [], error: null, errorCard: false });
    setFilePicker(null);
    setLocalStorage(null);
  });

  afterEach(() => {
    setFilePicker(null);
    setLocalStorage(null);
    if (originalPickerDescriptor) {
      Object.defineProperty(window, 'showDirectoryPicker', originalPickerDescriptor);
    } else {
      delete (window as any).showDirectoryPicker;
    }
  });

  it('⌘O / File → Open… without folder access shows the folder input that picks a copy', async () => {
    delete (window as any).showDirectoryPicker;

    const pickDirectory = vi.fn().mockResolvedValue(localFolderSource(createSeededFs('Should Not Load')));
    setFilePicker({ pickDirectory });
    const showInput = vi.fn();
    const unregister = registerCopyPicker(showInput);

    await useOpenStore.getState().open();
    unregister();

    expect(showInput).toHaveBeenCalledTimes(1);
    expect(pickDirectory).not.toHaveBeenCalled();
    expect(currentSession().file.getState().status).toBe('idle');
    expect(currentSession().file.getState().fs).toBeNull();
  });

  it('shows the input in the same call, while the key press or click still counts', () => {
    delete (window as any).showDirectoryPicker;
    const showInput = vi.fn();
    const unregister = registerCopyPicker(showInput);

    void useOpenStore.getState().open();
    unregister();

    expect(showInput).toHaveBeenCalledTimes(1);
  });

  it('an input that left the screen is no longer shown', async () => {
    delete (window as any).showDirectoryPicker;
    const first = vi.fn();
    const second = vi.fn();
    const unregisterFirst = registerCopyPicker(first);
    const unregisterSecond = registerCopyPicker(second);
    // The first one unmounting after the second mounted leaves the second in place.
    unregisterFirst();

    await useOpenStore.getState().open();
    unregisterSecond();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('still calls the picker when showDirectoryPicker is supported', async () => {
    (window as any).showDirectoryPicker = () => Promise.resolve();

    const pickDirectory = vi.fn().mockResolvedValue(localFolderSource(createSeededFs('Loaded')));
    setFilePicker({ pickDirectory });

    await useOpenStore.getState().open();

    expect(pickDirectory).toHaveBeenCalled();
    expect(currentSession().file.getState().status).toBe('loaded');
  });
});

// ---------------------------------------------------------------------------
// fileStore.openRecent() — multi-window / multi-tab behavior
// ---------------------------------------------------------------------------

describe('fileStore.openRecent()', () => {
  beforeEach(() => {
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      fs: null,
    });
    useOpenStore.setState({ recentProjects: [], error: null, errorCard: false });
    setFilePicker(null);
    setLocalStorage(null);
  });

  afterEach(() => {
    setFilePicker(null);
    setLocalStorage(null);
  });

  it('loads project in-place when no project is loaded (web path)', async () => {
    // openRecent on web without existing project => attempts in-place load
    // (will error on getHandle since no real IndexedDB, which is fine)
    await useOpenStore.getState().openRecent('/some/path');
    // Verify it attempted to load (error from missing handle is expected)
    expect(useOpenStore.getState().error).toBeTruthy();
  });

  it('opens new tab when a project is already loaded (web path)', async () => {
    // Load an initial project
    const initialFs = createSeededFs('Current Project');
    await currentSession().file.getState().openProject(memorySource(initialFs));
    expect(currentSession().file.getState().status).toBe('loaded');

    const mockWindowOpen = vi.fn();
    const origOpen = globalThis.window?.open;
    const origLocationDescriptor = Object.getOwnPropertyDescriptor(globalThis.window, 'location');
    Object.defineProperty(globalThis.window, 'open', { value: mockWindowOpen, writable: true });
    Object.defineProperty(globalThis.window, 'location', {
      value: { origin: 'http://localhost:5173', pathname: '/' },
      writable: true,
      configurable: true,
    });

    // Mock handleStore: a resolvable handle plus granted permission
    vi.doMock('@/platform/handleStore', () => ({
      getHandle: vi.fn().mockResolvedValue({}),
      requestHandlePermission: vi.fn().mockResolvedValue('granted'),
    }));

    await useOpenStore.getState().openRecent('/some/recent/path');

    expect(mockWindowOpen).toHaveBeenCalledWith(
      'http://localhost:5173/?recent=%2Fsome%2Frecent%2Fpath',
      '_blank',
    );

    // Current project should be unchanged
    expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Current Project');

    // Restore
    if (origOpen) {
      Object.defineProperty(globalThis.window, 'open', { value: origOpen, writable: true });
    }
    if (origLocationDescriptor) {
      Object.defineProperty(globalThis.window, 'location', origLocationDescriptor);
    }
    vi.doUnmock('@/platform/handleStore');
  });
});

// ---------------------------------------------------------------------------
// View-only copies: browsers without folder access copy a picked folder and open the copy
// ---------------------------------------------------------------------------

describe('view-only copies', () => {
  const SHOP = yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Shop' }, nodes: [{ id: 'api', type: 'compute/service' }] });
  const SHOP_CHANGED = yamlOf({
    apiVersion: 'archcanvas/v1',
    project: { name: 'Shop' },
    nodes: [
      { id: 'api', type: 'compute/service' },
      { id: 'db', type: 'data/database' },
    ],
  });
  const offline = (() => Promise.reject(new Error('no network in this test'))) as typeof fetch;
  const T0 = Date.parse('2026-12-20T10:00:00Z');

  let root: InMemoryFileSystem;
  let records: Map<string, CopyMeta>;
  let store: SnapshotStore;
  let storage: Storage;
  let now: number;

  function memoryMeta(): MetaStore {
    return {
      get: async (id) => records.get(id),
      put: async (m) => void records.set(m.id, { ...m }),
      delete: async (id) => void records.delete(id),
      list: async () => [...records.values()],
    };
  }

  const shopFolder = (main = SHOP) => pick({ 'shop/archcanvas/main.yaml': main, 'shop/README.md': '# shop' });
  const nodeIds = () => currentSession().file.getState().project?.root.data.nodes?.map((n) => n.id);
  const storedRecents = (): RecentProject[] => JSON.parse(storage.getItem('archcanvas:recentProjects') ?? '[]');
  /** Back to the start screen, as after a reload: nothing open, recents as stored. */
  const toStartScreen = () => {
    currentSession().file.setState({ project: null, source: null, fs: null, status: 'idle', error: null });
    useOpenStore.setState({ recentProjects: storedRecents() });
  };

  beforeEach(() => {
    currentSession().file.setState({
      project: null,
      dirtyCanvases: new Set(),
      status: 'idle',
      error: null,
      source: null,
      fs: null,
    });
    useOpenStore.setState({ recentProjects: [], error: null, errorCard: false, pendingReplace: null });
    storage = createMockStorage();
    setLocalStorage(storage);
    root = new InMemoryFileSystem('origin');
    records = new Map();
    store = createSnapshotStore({
      root: async () => memorySnapshotRoot(root),
      meta: memoryMeta(),
      ensure: { fetch: offline, tokenFor: async () => undefined },
    });
    setSnapshotStore(store);
    now = T0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    setSnapshotStore(null);
    setLocalStorage(null);
    vi.restoreAllMocks();
  });

  it('pickCopy opens the copy view-only and records a recent of kind copy', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());

    const s = currentSession().file.getState();
    expect(s.status).toBe('loaded');
    expect(s.error).toBeNull();
    expect(s.source?.kind).toBe('snapshot');
    expect(s.source?.capabilities).toEqual({ write: false, watch: false });
    expect(s.project?.root.data.project?.name).toBe('Shop');

    const [meta] = await store.list();
    expect(meta).toMatchObject({ name: 'Shop', copiedAt: T0 });
    expect(useOpenStore.getState().recentProjects).toEqual([
      { name: 'Shop', path: `copy:${meta.id}`, kind: 'copy', copyId: meta.id, copiedAt: T0, lastOpened: expect.any(String) },
    ]);
    // Kept where folder recents are kept, so it is there after a reload.
    expect(storedRecents()).toEqual(useOpenStore.getState().recentProjects);
  });

  it('a refused pick shows the reason on the start screen, and records no recent', async () => {
    await useOpenStore.getState().pickCopy(pick({ 'notes/todo.md': '- nothing here' }));

    // A page failure: the start screen's card, and the session is left alone.
    expect(currentSession().file.getState().status).toBe('idle');
    expect(currentSession().file.getState().error).toBeNull();
    expect(useOpenStore.getState().error).toBe(NO_PROJECT_TEXT);
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(useOpenStore.getState().recentProjects).toEqual([]);
    expect(await store.list()).toEqual([]);
  });

  it('a refused pick with a copy open keeps the copy and shows the reason in the banner', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    await useOpenStore.getState().pickCopy(pick({ 'notes/todo.md': '- nothing here' }));

    const s = currentSession().file.getState();
    expect(s.status).toBe('loaded');
    expect(s.project?.root.data.project?.name).toBe('Shop');
    expect(s.error).toBeNull();
    expect(useOpenStore.getState().error).toBe(NO_PROJECT_TEXT);
    expect(useOpenStore.getState().errorCard).toBe(false);
  });

  it('a storage error while copying is shown, not swallowed', async () => {
    const full: SnapshotStore = {
      ...store,
      create: () => Promise.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError')),
    };
    setSnapshotStore(full);

    await useOpenStore.getState().pickCopy(shopFolder());

    expect(currentSession().file.getState().status).toBe('idle');
    expect(useOpenStore.getState().error).toBe(COPY_NO_SPACE_TEXT);
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(useOpenStore.getState().recentProjects).toEqual([]);
  });

  it('any other failure while copying is shown with its message', async () => {
    setSnapshotStore({ ...store, create: () => Promise.reject(new Error('The disk went away.')) });

    await useOpenStore.getState().pickCopy(shopFolder());

    expect(currentSession().file.getState().status).toBe('idle');
    expect(useOpenStore.getState().error).toBe("Couldn't copy the project: The disk went away.");
    expect(useOpenStore.getState().errorCard).toBe(true);
  });

  describe("the browser's private storage", () => {
    const hadStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
    /** Copies go to the browser's private storage, whose root `getDirectory` gives. */
    const useBrowserStorage = (getDirectory: () => Promise<unknown>) => {
      Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory } });
      setSnapshotStore(
        createSnapshotStore({
          root: opfsSnapshotRoot,
          meta: memoryMeta(),
          ensure: { fetch: offline, tokenFor: async () => undefined },
        }),
      );
    };

    afterEach(() => {
      if (hadStorage) Object.defineProperty(navigator, 'storage', hadStorage);
      else delete (navigator as { storage?: unknown }).storage;
    });

    // Firefox's private windows refuse the root with a SecurityError, WebKit's with an UnknownError.
    for (const name of ['SecurityError', 'UnknownError']) {
      it(`refused with ${name}, says a private window can't keep a copy`, async () => {
        useBrowserStorage(() => Promise.reject(new DOMException('The operation failed.', name)));

        await useOpenStore.getState().pickCopy(shopFolder());

        expect(currentSession().file.getState().status).toBe('idle');
        expect(useOpenStore.getState().error).toBe(COPY_PRIVATE_WINDOW_TEXT);
        expect(useOpenStore.getState().errorCard).toBe(true);
        expect(useOpenStore.getState().recentProjects).toEqual([]);
      });
    }

    it('refused for another reason, shows that reason', async () => {
      useBrowserStorage(() => Promise.reject(new TypeError('getDirectory is not a function')));

      await useOpenStore.getState().pickCopy(shopFolder());

      expect(useOpenStore.getState().error).toBe("Couldn't copy the project: getDirectory is not a function");
    });

    it('full while the copy is written, says there is not enough storage', async () => {
      const full = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      const dir = {
        kind: 'directory',
        getDirectoryHandle: async () => dir,
        getFileHandle: async () => ({
          createWritable: async () => ({
            write: async () => {
              throw full();
            },
            close: async () => {},
          }),
        }),
        removeEntry: async () => {},
      };
      useBrowserStorage(async () => dir);

      await useOpenStore.getState().pickCopy(shopFolder());

      expect(currentSession().file.getState().status).toBe('idle');
      expect(useOpenStore.getState().error).toBe(COPY_NO_SPACE_TEXT);
      expect(useOpenStore.getState().errorCard).toBe(true);
    });
  });

  describe('the same project picked again', () => {
    let first: CopyMeta;

    beforeEach(async () => {
      await useOpenStore.getState().pickCopy(shopFolder());
      [first] = await store.list();
      now = T0 + 60_000;
    });

    it('asks before copying: pendingReplace names the project and its copies', async () => {
      await useOpenStore.getState().pickCopy(shopFolder(SHOP_CHANGED));

      expect(useOpenStore.getState().pendingReplace).toEqual({ name: 'Shop', existing: [first] });
      expect(await store.list()).toEqual([first]);
      expect(nodeIds()).toEqual(['api']);
    });

    it('replace keeps one copy, with the new files', async () => {
      await useOpenStore.getState().pickCopy(shopFolder(SHOP_CHANGED));
      await useOpenStore.getState().resolveReplace('replace');

      const copies = await store.list();
      expect(copies).toEqual([{ ...first, copiedAt: T0 + 60_000 }]);
      expect(useOpenStore.getState().pendingReplace).toBeNull();
      expect(currentSession().file.getState().source?.kind).toBe('snapshot');
      expect(nodeIds()).toEqual(['api', 'db']);
      expect(useOpenStore.getState().recentProjects).toEqual([
        expect.objectContaining({ kind: 'copy', copyId: first.id, copiedAt: T0 + 60_000 }),
      ]);
    });

    it('keep both keeps two copies with distinct dates', async () => {
      await useOpenStore.getState().pickCopy(shopFolder(SHOP_CHANGED));
      await useOpenStore.getState().resolveReplace('keep-both');

      const copies = await store.list();
      expect(copies).toHaveLength(2);
      expect(copies[1]).toEqual(first);
      expect(copies[0]).toMatchObject({ name: 'Shop', copiedAt: T0 + 60_000 });
      expect(copies[0].id).not.toBe(first.id);
      // The first copy still holds its own files.
      const reopened = await store.open(first.id);
      expect(reopened.ok && (await reopened.source.fs.readFile('archcanvas/main.yaml'))).toBe(SHOP);

      const recents = useOpenStore.getState().recentProjects;
      expect(recents.map((r) => [r.kind, r.copyId, r.copiedAt])).toEqual([
        ['copy', copies[0].id, T0 + 60_000],
        ['copy', first.id, T0],
      ]);
      expect(nodeIds()).toEqual(['api', 'db']);
    });

    it('cancel changes nothing', async () => {
      const before = useOpenStore.getState().recentProjects;
      await useOpenStore.getState().pickCopy(shopFolder(SHOP_CHANGED));
      await useOpenStore.getState().resolveReplace('cancel');

      expect(useOpenStore.getState().pendingReplace).toBeNull();
      expect(await store.list()).toEqual([first]);
      expect(useOpenStore.getState().recentProjects).toEqual(before);
      expect(nodeIds()).toEqual(['api']);
    });

    it('with two copies already, Replace refreshes the newest', async () => {
      await useOpenStore.getState().pickCopy(shopFolder());
      await useOpenStore.getState().resolveReplace('keep-both');
      const [newest] = await store.list();
      now = T0 + 120_000;

      await useOpenStore.getState().pickCopy(shopFolder(SHOP_CHANGED));
      expect(useOpenStore.getState().pendingReplace?.existing.map((m) => m.id)).toEqual([newest.id, first.id]);
      await useOpenStore.getState().resolveReplace('replace');

      const copies = await store.list();
      expect(copies.map((m) => [m.id, m.copiedAt])).toEqual([
        [newest.id, T0 + 120_000],
        [first.id, T0],
      ]);
    });
  });

  it('openCopy reopens a copy from Recent with no pick', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    const [meta] = await store.list();
    toStartScreen();

    await useOpenStore.getState().openCopy(meta.id);

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().file.getState().source?.kind).toBe('snapshot');
    expect(nodeIds()).toEqual(['api']);
  });

  it('openCopy of a gone copy says so, and removes the recent', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    const [meta] = await store.list();
    toStartScreen();
    // The browser cleared the site's storage behind the app's back.
    for (const file of await root.listFilesRecursive(`snapshots/${meta.id}`)) await root.deleteFile(file);

    await useOpenStore.getState().openCopy(meta.id);

    expect(currentSession().file.getState().status).toBe('idle');
    expect(useOpenStore.getState().error).toBe(COPY_GONE_TEXT);
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(useOpenStore.getState().recentProjects).toEqual([]);
    expect(storedRecents()).toEqual([]);
    expect(records.size).toBe(0);
  });

  it('removeCopy deletes the copy and its recent', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    const [meta] = await store.list();
    toStartScreen();

    await useOpenStore.getState().removeCopy(meta.id);

    expect(await store.list()).toEqual([]);
    expect(await root.listFilesRecursive('snapshots')).toEqual([]);
    expect(useOpenStore.getState().recentProjects).toEqual([]);
    expect(storedRecents()).toEqual([]);
  });

  it('a copy that fails to be removed keeps its entry and says why', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    const [meta] = await store.list();
    toStartScreen();
    setSnapshotStore({ ...store, remove: () => Promise.reject(new Error('The storage is locked.')) });

    await useOpenStore.getState().removeCopy(meta.id);

    expect(useOpenStore.getState().recentProjects).toHaveLength(1);
    expect(useOpenStore.getState().error).toBe("Couldn't remove the copy: The storage is locked.");
  });

  it('later folders never push a copy out of Recent: its entry is the only way back to it', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    for (let i = 0; i < 6; i++) {
      await useOpenStore.getState().openPickedFolder(localFolderSource(createSeededFs(`Folder ${i}`)));
    }

    const recents = useOpenStore.getState().recentProjects;
    expect(recents.filter((r) => r.kind !== 'copy')).toHaveLength(5);
    expect(recents.filter((r) => r.kind === 'copy').map((r) => r.name)).toEqual(['Shop']);
  });
});
