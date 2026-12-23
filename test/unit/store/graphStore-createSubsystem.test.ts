import { describe, it, expect, beforeEach, vi } from 'vitest';
import { enablePatches } from 'immer';
import { useFileStore } from '@/store/fileStore';
import { useRegistryStore } from '@/store/registryStore';
import { useGraphStore } from '@/store/graphStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { serializeCanvas } from '@/storage/yamlCodec';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { resetSessionFiles } from '@/storage/sessionFiles';
import { watchProjectFiles } from '@/store/diskSyncWatch';
import { defaultSession } from '@/session';
import { memorySource } from '@/platform/projectSource';

enablePatches();

function makeMainYaml() {
  return serializeCanvas({
    apiVersion: 'archcanvas/v1',
    project: { name: 'Test' },
    nodes: [
      { id: 'node-a', type: 'compute/service', displayName: 'Node A' },
    ],
    edges: [],
  } as any);
}

async function setupStores() {
  useFileStore.setState({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
  });
  const fs = new InMemoryFileSystem();
  fs.seed({ 'archcanvas/main.yaml': makeMainYaml() });
  await useFileStore.getState().openProject(memorySource(fs));
  await useRegistryStore.getState().initialize();
  return fs;
}

describe('graphStore.createSubsystem', () => {
  beforeEach(async () => {
    await setupStores();
  });

  it('creates subsystem: RefNode in parent + child canvas registered', () => {
    const result = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'order-svc',
      type: 'compute/service',
      displayName: 'Order Service',
    });
    expect(result.ok).toBe(true);

    // RefNode in parent
    const root = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!;
    const refNode = root.data.nodes!.find((n) => n.id === 'order-svc');
    expect(refNode).toBeDefined();
    expect('ref' in refNode!).toBe(true);

    // Child canvas registered
    const child = useFileStore.getState().getCanvas('order-svc');
    expect(child).toBeDefined();
    expect(child!.data.type).toBe('compute/service');
    expect(child!.data.displayName).toBe('Order Service');
    expect(child!.filePath).toBe('archcanvas/order-svc.yaml');
  });

  it('marks both parent and child as dirty', () => {
    useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'order-svc',
      type: 'compute/service',
    });
    const dirty = useFileStore.getState().dirtyCanvases;
    expect(dirty.has(ROOT_CANVAS_KEY)).toBe(true);
    expect(dirty.has('order-svc')).toBe(true);
  });

  it('returns CANVAS_NOT_FOUND for invalid parent', () => {
    const result = useGraphStore.getState().createSubsystem('nonexistent', {
      id: 'order-svc',
      type: 'compute/service',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('CANVAS_NOT_FOUND');
  });

  it('returns CANVAS_ALREADY_EXISTS on canvas ID collision', () => {
    // Create first
    useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'order-svc',
      type: 'compute/service',
    });
    // Try duplicate
    const result = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'order-svc',
      type: 'compute/service',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('CANVAS_ALREADY_EXISTS');
  });

  it('returns DUPLICATE_NODE_ID when RefNode ID collides with existing node', () => {
    // 'node-a' already exists as an InlineNode
    const result = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'node-a',
      type: 'compute/service',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('DUPLICATE_NODE_ID');
    // Canvas is registered (orphan) but parent is unchanged — acceptable per spec
  });

  it('returns UNKNOWN_SUBSYSTEM_TYPE for invalid type', () => {
    const result = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'order-svc',
      type: 'nonexistent/type',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('UNKNOWN_SUBSYSTEM_TYPE');
  });

  it('resolves displayName from NodeDef when omitted', () => {
    useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
      id: 'order-svc',
      type: 'compute/service',
    });
    const child = useFileStore.getState().getCanvas('order-svc');
    // compute/service NodeDef has displayName "Service"
    expect(child!.data.displayName).toBe('Service');
  });

  describe('fileName', () => {
    const make = (fileName?: string) =>
      useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, {
        id: 'order-svc',
        type: 'compute/service',
        fileName,
      });

    it('creates the file the caller named and points the ref at it', () => {
      expect(make('billing.yaml').ok).toBe(true);
      expect(useFileStore.getState().getCanvas('order-svc')!.filePath).toBe('archcanvas/billing.yaml');
      const node = useFileStore.getState().getCanvas(ROOT_CANVAS_KEY)!.data.nodes!.find((n) => n.id === 'order-svc');
      expect(node).toMatchObject({ ref: 'billing.yaml' });
    });

    it.each(['a/b.yaml', '../x.yaml', 'x.yml', '.hidden.yaml', ''])('refuses %j and changes nothing', (name) => {
      const result = make(name);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('INVALID_FILE_NAME');
      expect(useFileStore.getState().getCanvas('order-svc')).toBeUndefined();
      expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
    });

    it('refuses a name another canvas already uses', () => {
      expect(make('main.yaml').ok).toBe(false);
      const result = make('MAIN.yaml');
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('FILE_NAME_TAKEN');
    });
  });
});

describe('graphStore.createSubsystem in a plain project with files on disk', () => {
  const STRAY = 'a: stray\n';
  let fs: InMemoryFileSystem;

  beforeEach(async () => {
    useFileStore.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    resetSessionFiles();
    fs = new InMemoryFileSystem();
    fs.seed({ 'archcanvas/main.yaml': makeMainYaml(), 'archcanvas/stray.yaml': STRAY });
    await useFileStore.getState().openProject(memorySource(fs));
    await useRegistryStore.getState().initialize();
  });

  it.each(['stray.yaml', 'STRAY.yaml', 'registry.lock.yaml', 'main.yaml', 'settings.yaml'])(
    'refuses the typed name %s and creates and writes nothing',
    (fileName) => {
      const before = fs.getAll();
      const r = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'billing', type: 'compute/service', fileName });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('FILE_NAME_TAKEN');
      expect(useFileStore.getState().getCanvas('billing')).toBeUndefined();
      expect(useFileStore.getState().dirtyCanvases.size).toBe(0);
      expect(fs.getAll()).toEqual(before);
    },
  );

  it('a derived id that matches a file on disk gets a -2 name; save and reload stay clean', async () => {
    const r = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'stray', type: 'compute/service' });
    expect(r.ok).toBe(true);
    expect(useFileStore.getState().getCanvas('stray')!.filePath).toBe('archcanvas/stray-2.yaml');
    await useFileStore.getState().saveAll(fs);
    expect(useFileStore.getState().error).toBeNull();
    await useFileStore.getState().openProject(memorySource(fs));
    expect(useFileStore.getState().project!.errors).toEqual([]);
    expect(useFileStore.getState().getCanvas('stray')!.data.type).toBe('compute/service');
    expect(fs.getAll()['archcanvas/stray.yaml']).toBe(STRAY);
  });
});

describe('a file an agent adds under archcanvas after the project opened', () => {
  it('is not taken by a new subsystem once the watcher has polled', async () => {
    vi.useFakeTimers();
    useFileStore.setState({ project: null, fs: null, dirtyCanvases: new Set(), status: 'idle', error: null });
    const unwatch = watchProjectFiles(defaultSession());
    try {
      const fs = new InMemoryFileSystem();
      fs.seed({ 'archcanvas/main.yaml': makeMainYaml() });
      await useFileStore.getState().openProject(memorySource(fs));
      await useRegistryStore.getState().initialize();
      // Referenced by nothing yet, so only a listing of the folder can know the name is taken.
      await fs.writeFile('archcanvas/late.yaml', 'type: compute/service\n');
      await vi.advanceTimersByTimeAsync(3000 + 50);
      const r = useGraphStore.getState().createSubsystem(ROOT_CANVAS_KEY, { id: 'late', type: 'compute/service' });
      expect(r.ok).toBe(true);
      expect(useFileStore.getState().getCanvas('late')!.filePath).toBe('archcanvas/late-2.yaml');
    } finally {
      unwatch();
      vi.useRealTimers();
    }
  });
});
