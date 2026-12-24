import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import {
  useOpenStore,
  setSnapshotStore,
  setLocalStorage,
  COPY_NO_SPACE_TEXT,
} from '@/shell/openStore';
import { currentSession } from '@/shell/currentSession';
import { renderInShell } from '../../helpers/session';
import { ProjectGate } from '@/components/layout/ProjectGate';
import { FileErrorBanner } from '@/components/layout/FileErrorBanner';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, NOT_A_PROJECT_TEXT } from '@/platform/projectSource';
import { TemplatePickerDialogWrapper } from '@/components/templates/TemplatePickerDialogWrapper';
import { App } from '@/App';
import { serializeCanvas } from '@/storage/yamlCodec';
import { createSnapshotStore, memorySnapshotRoot, type CopyMeta, type MetaStore } from '@/shell/snapshot';
import { pick } from '../../shell/snapshot/pickedFiles';

const template = {
  id: 't', name: 'T', description: '', tags: [],
  canvas: { project: { name: 'T' }, nodes: [], edges: [], entities: [] },
};
vi.mock('@/components/templates/TemplatePickerDialog', () => ({
  TemplatePickerDialog: ({ onSelect }: { onSelect: (t: unknown) => Promise<void> }) => (
    <button onClick={() => void onSelect(template)}>Pick template</button>
  ),
}));

// The page's side of copies, the replace prompt and onboarding.

const SHOP = serializeCanvas({
  apiVersion: 'archcanvas/v1',
  project: { name: 'Shop' },
  nodes: [{ id: 'api', type: 'compute/service' }],
} as never);

function mockStorage(): Storage {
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

let records: Map<string, CopyMeta>;
let root: InMemoryFileSystem;
const meta: MetaStore = {
  get: async (id) => records.get(id),
  put: async (m) => void records.set(m.id, { ...m }),
  delete: async (id) => void records.delete(id),
  list: async () => [...records.values()],
};
const offline = (() => Promise.reject(new Error('no network in this test'))) as typeof fetch;
const shopFolder = () => pick({ 'shop/archcanvas/main.yaml': SHOP, 'shop/README.md': '# shop' });

beforeEach(() => {
  currentSession().file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null, source: null, projectPath: null });
  useOpenStore.setState({ recentProjects: [], error: null, errorCard: false, pendingReplace: null });
  setLocalStorage(mockStorage());
  records = new Map();
  root = new InMemoryFileSystem('origin');
  setSnapshotStore(createSnapshotStore({
    root: async () => memorySnapshotRoot(root),
    meta,
    ensure: { fetch: offline, tokenFor: async () => undefined },
  }));
});

afterEach(() => {
  setSnapshotStore(null);
  setLocalStorage(null);
  vi.restoreAllMocks();
});

describe('copy pick, replace prompt, replace or keep both', () => {
  it('a second pick of the same project asks first; Replace refreshes the copy, Keep both adds one', async () => {
    await useOpenStore.getState().pickCopy(shopFolder());
    const first = useOpenStore.getState().recentProjects.filter((r) => r.kind === 'copy');
    expect(first).toHaveLength(1);
    expect(currentSession().file.getState().status).toBe('loaded');

    await useOpenStore.getState().pickCopy(shopFolder());
    expect(useOpenStore.getState().pendingReplace?.name).toBe('Shop');
    expect(useOpenStore.getState().recentProjects.filter((r) => r.kind === 'copy')).toHaveLength(1);

    await useOpenStore.getState().resolveReplace('replace');
    expect(useOpenStore.getState().pendingReplace).toBeNull();
    expect(useOpenStore.getState().recentProjects.filter((r) => r.kind === 'copy')).toHaveLength(1);

    await useOpenStore.getState().pickCopy(shopFolder());
    await useOpenStore.getState().resolveReplace('keep-both');
    expect(useOpenStore.getState().recentProjects.filter((r) => r.kind === 'copy')).toHaveLength(2);

    await useOpenStore.getState().pickCopy(shopFolder());
    await useOpenStore.getState().resolveReplace('cancel');
    expect(useOpenStore.getState().pendingReplace).toBeNull();
    expect(useOpenStore.getState().recentProjects.filter((r) => r.kind === 'copy')).toHaveLength(2);
  });
});

describe('a copy failure', () => {
  it('shows on the start screen, with the session idle', async () => {
    const store = createSnapshotStore({
      root: async () => memorySnapshotRoot(root),
      meta: { ...meta, put: async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); } },
      ensure: { fetch: offline, tokenFor: async () => undefined },
    });
    setSnapshotStore(store);

    await useOpenStore.getState().pickCopy(shopFolder());

    expect(useOpenStore.getState().error).toBe(COPY_NO_SPACE_TEXT);
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(currentSession().file.getState().status).toBe('idle');
    expect(currentSession().file.getState().error).toBeNull();
    renderInShell(<ProjectGate />);
    expect(screen.getByRole('alert')).toHaveTextContent(COPY_NO_SPACE_TEXT);
    expect(screen.queryByText('Loading project...')).toBeNull();
  });

  it('with a project open shows in the banner and leaves the project loaded', async () => {
    const existing = new InMemoryFileSystem('Existing');
    existing.seed({ 'archcanvas/main.yaml': SHOP });
    await currentSession().file.getState().openProject(memorySource(existing));
    await useOpenStore.getState().openCopy('missing-id');

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().file.getState().error).toBeNull();
    expect(useOpenStore.getState().errorCard).toBe(false);
    renderInShell(<FileErrorBanner />);
    expect(screen.getByText('This copy is gone — pick the folder again')).toBeTruthy();
  });

  it("over a project in its error state puts that state back, in the same session, with the failure on the card", async () => {
    // A template that fails to apply leaves the project bound, in 'error' (the start screen's card).
    const existing = new InMemoryFileSystem('Existing');
    existing.seed({ 'archcanvas/main.yaml': SHOP });
    await currentSession().file.getState().openProject(memorySource(existing));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(existing, 'writeFile').mockRejectedValue(new Error('Read-only volume.'));
    const { unmount } = renderInShell(<TemplatePickerDialogWrapper />);
    fireEvent.click(screen.getByText('Pick template'));
    await waitFor(() => expect(currentSession().file.getState().status).toBe('error'));
    expect(currentSession().file.getState().error).toBe('Failed to apply template: Read-only volume.');
    unmount();
    const before = currentSession();
    const statuses: string[] = [];
    before.file.subscribe((s, prev) => {
      if (s.status !== prev.status) statuses.push(s.status);
    });
    // The copy is made; opening it fails, before any swap.
    setSnapshotStore({
      ...createSnapshotStore({ root: async () => memorySnapshotRoot(root), meta, ensure: { fetch: offline, tokenFor: async () => undefined } }),
      open: () => Promise.reject(new Error('disk gone')),
    });

    await useOpenStore.getState().pickCopy(shopFolder());

    // Positive control: the copy did put the screen in 'loading'; the failure put 'error' back.
    expect(statuses).toEqual(['loading', 'error']);
    expect(currentSession()).toBe(before);
    expect(before.disposed).toBe(false);
    expect(before.file.getState().status).toBe('error');
    expect(before.file.getState().fs).not.toBeNull();
    // The copy's start cleared the session's own message, as a load starting does: the card says what failed now.
    expect(before.file.getState().error).toBeNull();
    expect(useOpenStore.getState()).toMatchObject({ error: "Couldn't open the copy: disk gone", errorCard: true });
    renderInShell(<App />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent("Couldn't open the copy: disk gone");
    expect(screen.queryByTestId('main-canvas')).toBeNull();
  });
});

describe('onboarding', () => {
  async function toOnboarding(name = 'Fresh') {
    const fs = new InMemoryFileSystem(name);
    await currentSession().file.getState().openProject(memorySource(fs));
    expect(currentSession().file.getState().status).toBe('needs_onboarding');
    return fs;
  }

  it('cancelOnboarding returns to the start screen in a fresh session, with recents kept', async () => {
    await toOnboarding();
    useOpenStore.setState({
      recentProjects: [{ name: 'Prev', path: '/prev', lastOpened: '2026-01-01T00:00:00.000Z' }],
      error: 'stale',
      errorCard: true,
    });
    const wizard = currentSession();

    useOpenStore.getState().cancelOnboarding();

    expect(currentSession()).not.toBe(wizard);
    expect(wizard.disposed).toBe(true);
    expect(currentSession().file.getState().fs).toBeNull();
    expect(currentSession().file.getState().source).toBeNull();
    expect(currentSession().file.getState().status).toBe('idle');
    expect(currentSession().file.getState().project).toBeNull();
    expect(currentSession().file.getState().projectPath).toBeNull();
    expect(useOpenStore.getState().recentProjects).toHaveLength(1);
    expect(useOpenStore.getState().error).toBeNull();
  });

  it('completeOnboarding writes through the session fs and adds a recent', async () => {
    const fs = await toOnboarding('Fresh');

    await useOpenStore.getState().completeOnboarding('blank');

    expect(await fs.exists('archcanvas/main.yaml')).toBe(true);
    expect(currentSession().file.getState().status).toBe('loaded');
    expect(useOpenStore.getState().recentProjects.map((r) => r.name)).toEqual(['Fresh']);
  });
});

describe('a stale page error', () => {
  it('clears when a copy opens', async () => {
    useOpenStore.getState();
    useOpenStore.setState({ error: 'Permission denied. Please try again.', errorCard: false });
    await useOpenStore.getState().pickCopy(shopFolder());
    expect(currentSession().file.getState().status).toBe('loaded');
    expect(useOpenStore.getState().error).toBeNull();
  });

  it('clears when a template is applied through the template picker', async () => {
    const fs = new InMemoryFileSystem('Tpl');
    fs.seed({ 'archcanvas/main.yaml': SHOP });
    await currentSession().file.getState().openProject(memorySource(fs));
    useOpenStore.setState({ error: 'Permission denied. Please try again.', errorCard: false });
    renderInShell(<TemplatePickerDialogWrapper />);

    fireEvent.click(screen.getByText('Pick template'));

    await waitFor(() => expect(useOpenStore.getState().error).toBeNull());
    expect(currentSession().file.getState().status).toBe('loaded');
  });
});

describe('a copy failure after a failed load', () => {
  it('shows the card with its message, not the old workbench', async () => {
    const first = new InMemoryFileSystem('First');
    first.seed({ 'archcanvas/main.yaml': SHOP });
    await useOpenStore.getState().openPickedFolder(memorySource(first));
    expect(currentSession().file.getState().status).toBe('loaded');
    // A second open fails to load: the start screen's card, in a fresh session with no project.
    const broken = new InMemoryFileSystem('Broken');
    broken.seed({ 'archcanvas/main.yaml': 'apiVersion: archcanvas/v1\nnodes: [oops' });
    await useOpenStore.getState().openPickedFolder(memorySource(broken));
    expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null });
    expect(useOpenStore.getState().errorCard).toBe(true);

    setSnapshotStore(createSnapshotStore({
      root: async () => memorySnapshotRoot(root),
      meta: { ...meta, put: async () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); } },
      ensure: { fetch: offline, tokenFor: async () => undefined },
    }));
    await useOpenStore.getState().pickCopy(shopFolder());

    // The copy's 'loading' is undone, back to the start screen it replaced.
    expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null });
    renderInShell(<App />);
    expect(screen.getByRole('alert')).toHaveTextContent(COPY_NO_SPACE_TEXT);
    expect(screen.queryByTestId('main-canvas')).toBeNull();
  });
});

describe('onboarding failures replace a stale page error', () => {
  it('a main.yaml that is not ours shows onboarding\'s message', async () => {
    const fs = new InMemoryFileSystem('Fresh');
    await currentSession().file.getState().openProject(memorySource(fs));
    fs.seed({ 'archcanvas/main.yaml': 'name: someone else\n' });
    useOpenStore.setState({ error: "Couldn't open the folder: stale", errorCard: true });
    const wizard = currentSession();

    await useOpenStore.getState().completeOnboarding('blank');

    // On the start screen's card, in a fresh session.
    expect(useOpenStore.getState()).toMatchObject({ error: NOT_A_PROJECT_TEXT, errorCard: true });
    expect(currentSession()).not.toBe(wizard);
    expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null, error: null });
  });

  it('a load that fails shows the load message', async () => {
    const fs = new InMemoryFileSystem('Fresh');
    await currentSession().file.getState().openProject(memorySource(fs));
    useOpenStore.setState({ error: "Couldn't open the folder: stale", errorCard: true });
    vi.spyOn(currentSession().file.getState(), 'loadProject').mockImplementation(async () => {
      currentSession().file.setState({ status: 'error', error: 'load failed' });
    });
    const wizard = currentSession();

    await useOpenStore.getState().completeOnboarding('blank');

    // On the start screen's card, in a fresh session.
    expect(useOpenStore.getState()).toMatchObject({ error: 'load failed', errorCard: true });
    expect(currentSession()).not.toBe(wizard);
    expect(currentSession().file.getState()).toMatchObject({ status: 'idle', fs: null, error: null });
  });
});
