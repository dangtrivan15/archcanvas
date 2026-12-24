import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { useOpenStore, setFilePicker, setLocalStorage, type RecentProject } from '@/shell/openStore';
import { currentSession } from '@/shell/currentSession';
import { renderInSession } from '../../helpers/session';
import { ProjectGate } from '@/components/layout/ProjectGate';
import { FileErrorBanner } from '@/components/layout/FileErrorBanner';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource, localFolderSource } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';

// The page's side of opening a project: where a failure to open shows, and the recent list.

function seededFs(name: string): InMemoryFileSystem {
  const fs = new InMemoryFileSystem(name);
  fs.seed({
    'archcanvas/main.yaml': serializeCanvas({
      apiVersion: 'archcanvas/v1',
      project: { name },
      nodes: [{ id: 'svc-api', type: 'compute/service' }],
    } as never),
  });
  return fs;
}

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

beforeEach(() => {
  currentSession().file.setState({ project: null, dirtyCanvases: new Set(), status: 'idle', error: null, fs: null, source: null });
  useOpenStore.setState({ recentProjects: [], error: null, errorCard: false });
  setFilePicker(null);
  setLocalStorage(null);
  (window as unknown as { showDirectoryPicker: () => Promise<unknown> }).showDirectoryPicker = () => Promise.resolve();
});

afterEach(() => {
  setFilePicker(null);
  setLocalStorage(null);
});

describe('a failed Open', () => {
  it('at the start screen shows on ProjectGate, and leaves the session status alone', async () => {
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('The folder is not allowed.')) });

    await useOpenStore.getState().open();

    expect(useOpenStore.getState().error).toBe("Couldn't open the folder: The folder is not allowed.");
    expect(currentSession().file.getState().status).toBe('idle');
    expect(currentSession().file.getState().error).toBeNull();

    renderInSession(<ProjectGate />, currentSession());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent("Couldn't open the folder: The folder is not allowed.");
  });

  it('with a project open shows in the FileErrorBanner, and the project stays loaded', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Existing')));
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('Storage is full.')) });

    await useOpenStore.getState().open();

    expect(currentSession().file.getState().status).toBe('loaded');
    expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Existing');
    expect(currentSession().file.getState().error).toBeNull();
    expect(useOpenStore.getState().error).toBe("Couldn't open the folder: Storage is full.");

    renderInSession(<FileErrorBanner />, currentSession());
    expect(screen.getByText("Couldn't open the folder: Storage is full.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(useOpenStore.getState().error).toBeNull();
  });
});

describe('Open Recent', () => {
  it('with a project open opens a new tab, and keeps the project', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Current')));
    const windowOpen = vi.fn();
    const origOpen = window.open;
    const origLocation = Object.getOwnPropertyDescriptor(window, 'location');
    Object.defineProperty(window, 'open', { value: windowOpen, writable: true });
    Object.defineProperty(window, 'location', {
      value: { origin: 'http://localhost:5173', pathname: '/' },
      writable: true,
      configurable: true,
    });
    vi.doMock('@/platform/handleStore', () => ({
      getHandle: vi.fn().mockResolvedValue({}),
      requestHandlePermission: vi.fn().mockResolvedValue('granted'),
    }));
    try {
      await useOpenStore.getState().openRecent('/some/recent/path');
      expect(windowOpen).toHaveBeenCalledWith('http://localhost:5173/?recent=%2Fsome%2Frecent%2Fpath', '_blank');
      expect(currentSession().file.getState().project?.root.data.project?.name).toBe('Current');
    } finally {
      Object.defineProperty(window, 'open', { value: origOpen, writable: true });
      if (origLocation) Object.defineProperty(window, 'location', origLocation);
      vi.doUnmock('@/platform/handleStore');
    }
  });
});

describe('recent projects', () => {
  it('persist under the same localStorage key', async () => {
    const storage = mockStorage();
    setLocalStorage(storage);
    setFilePicker({ pickDirectory: vi.fn().mockResolvedValue(localFolderSource(seededFs('Stored Project'))) });

    await useOpenStore.getState().open();

    const stored = JSON.parse(storage.getItem('archcanvas:recentProjects')!) as RecentProject[];
    expect(stored[0].name).toBe('Stored Project');
    expect(useOpenStore.getState().recentProjects[0].name).toBe('Stored Project');
  });

  it('recents honour setLocalStorage set before first use', async () => {
    const storage = mockStorage();
    const seeded: RecentProject[] = [{ name: 'Seeded', path: '/seeded', lastOpened: '2026-01-01T00:00:00.000Z' }];
    storage.setItem('archcanvas:recentProjects', JSON.stringify(seeded));

    vi.resetModules();
    const fresh = await import('@/shell/openStore');
    fresh.setLocalStorage(storage);

    expect(fresh.useOpenStore.getState().recentProjects).toEqual(seeded);
  });
});

describe('where a page failure shows when the session is already in its error state', () => {
  const refused = 'The folder you picked is the project folder itself.';

  function refuseAFolder() {
    currentSession().file.setState({ status: 'error', error: refused, fs: null });
  }

  function mockHandles(getHandle: () => Promise<unknown>) {
    vi.doMock('@/platform/handleStore', () => ({
      getHandle,
      requestHandlePermission: vi.fn().mockResolvedValue('granted'),
      storeHandle: vi.fn().mockResolvedValue(undefined),
      removeHandle: vi.fn().mockResolvedValue(undefined),
    }));
  }

  afterEach(() => vi.doUnmock('@/platform/handleStore'));

  it('an Open… whose picker throws shows on the card, not nowhere', async () => {
    refuseAFolder();
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('The folder is not allowed.')) });

    await useOpenStore.getState().open();

    renderInSession(<ProjectGate />, currentSession());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent("Couldn't open the folder: The folder is not allowed.");
    expect(alert).not.toHaveTextContent(refused);
  });

  it('an Open Recent failure replaces the load error on the card', async () => {
    refuseAFolder();
    mockHandles(() => Promise.resolve(null));

    await useOpenStore.getState().openRecent('/gone');

    renderInSession(<ProjectGate />, currentSession());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Project no longer accessible. Removed from recents.');
    expect(alert).not.toHaveTextContent(refused);
    expect(screen.getAllByText('Project no longer accessible. Removed from recents.')).toHaveLength(1);
  });

  it('with a project and the error state set, a picker failure shows on the card', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Existing')));
    currentSession().file.setState({ status: 'error', error: null });
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('Storage is full.')) });

    await useOpenStore.getState().open();

    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't open the folder: Storage is full.");
    expect(screen.getAllByText("Couldn't open the folder: Storage is full.")).toHaveLength(1);
  });

  it('with a project and the error state set, a blocked new tab shows on the card', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Existing')));
    currentSession().file.setState({ status: 'error', error: null });
    const origOpen = window.open;
    Object.defineProperty(window, 'open', { value: vi.fn().mockReturnValue(null), writable: true });
    mockHandles(() => Promise.resolve(null));
    setFilePicker({
      pickDirectory: vi.fn().mockResolvedValue(memorySource({ getRootHandle: () => ({ name: 'n' }) } as never, 'n')),
    });
    try {
      await useOpenStore.getState().open();
    } finally {
      Object.defineProperty(window, 'open', { value: origOpen, writable: true });
    }

    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByRole('alert')).toHaveTextContent('The browser blocked the new tab.');
  });

  it('an Open Recent failure after an Open… card failure stays on the card', async () => {
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('The folder is not allowed.')) });
    await useOpenStore.getState().open();
    mockHandles(() => Promise.resolve(null));

    await useOpenStore.getState().openRecent('/gone');

    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByRole('alert')).toHaveTextContent('Project no longer accessible. Removed from recents.');
    expect(screen.getAllByText('Project no longer accessible. Removed from recents.')).toHaveLength(1);
  });

  it('a new Open… keeps the card for its next failure after clearing the message', async () => {
    setFilePicker({ pickDirectory: vi.fn().mockRejectedValue(new Error('first')) });
    await useOpenStore.getState().open();
    setFilePicker({ pickDirectory: vi.fn().mockResolvedValue(null) });
    await useOpenStore.getState().open();
    expect(useOpenStore.getState().error).toBeNull();
    expect(useOpenStore.getState().errorCard).toBe(true);
  });
});

describe('a page failure clears with the project failure line, as before the split', () => {
  const failure = 'Project no longer accessible. Removed from recents.';

  beforeEach(async () => {
    // Touch the page store so it is built, and so is watching the session.
    useOpenStore.getState();
  });

  it('a save that succeeds clears it', async () => {
    const fs = seededFs('Saved');
    await currentSession().file.getState().openProject(memorySource(fs));
    useOpenStore.setState({ error: failure });
    await currentSession().file.getState().saveAll(fs);
    expect(useOpenStore.getState().error).toBeNull();
  });

  it('a successful load clears it', async () => {
    const fs = seededFs('Loaded');
    await currentSession().file.getState().openProject(memorySource(fs));
    useOpenStore.setState({ error: failure });
    await currentSession().file.getState().loadProject(fs);
    expect(useOpenStore.getState().error).toBeNull();
  });

  it('cancelling onboarding clears it', async () => {
    useOpenStore.getState().cancelOnboarding();
    useOpenStore.setState({ error: failure, errorCard: true });
    useOpenStore.getState().cancelOnboarding();
    expect(useOpenStore.getState().error).toBeNull();
    expect(useOpenStore.getState().errorCard).toBe(false);
  });
});

describe('a project failure after a page failure', () => {
  const pageFailure = "Couldn't open the folder: Storage is full.";
  function showPageFailure() {
    useOpenStore.setState({ error: pageFailure, errorCard: true });
  }

  it('from a failing loadProject shows the load failure, not the page message', async () => {
    const fs = seededFs('Broken');
    vi.spyOn(fs, 'readFile').mockRejectedValue(new Error('Disk gone.'));
    showPageFailure();

    await currentSession().file.getState().loadProject(fs);

    expect(currentSession().file.getState().status).toBe('error');
    expect(useOpenStore.getState().error).toBeNull();
    renderInSession(<ProjectGate />, currentSession());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent('Disk gone.');
    expect(alert).not.toHaveTextContent(pageFailure);
  });

  it('from a template that fails to apply shows that failure', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Existing')));
    showPageFailure();

    currentSession().file.setState({ status: 'error', error: 'Failed to apply template: nope', errorsRaised: currentSession().file.getState().errorsRaised + 1 });

    // A failed apply puts the session in `error`, so the start screen's card shows it.
    renderInSession(<ProjectGate />, currentSession());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to apply template: nope');
    expect(alert).not.toHaveTextContent(pageFailure);
  });

  it('from a failing save shows the save failure', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Existing')));
    const fs = currentSession().file.getState().fs!;
    currentSession().file.getState().markDirty('__root__');
    vi.spyOn(fs, 'writeFile').mockRejectedValue(new Error('Read-only volume.'));
    // saveAll clears first, then fails: the page failure shown before the save is gone, the save failure shows.
    showPageFailure();

    await currentSession().file.getState().saveAll(fs);

    expect(currentSession().file.getState().error).toContain('Failed to save');
    renderInSession(<FileErrorBanner />, currentSession());
    expect(screen.getByText(/Failed to save/)).toBeTruthy();
    expect(screen.queryByText(pageFailure)).toBeNull();
  });

  it('with the same message raised twice still replaces a page failure in between', async () => {
    await currentSession().file.getState().openProject(memorySource(seededFs('Existing')));
    const raise = () => currentSession().file.setState({ error: 'Failed to save: same', errorsRaised: currentSession().file.getState().errorsRaised + 1 });
    raise();
    showPageFailure();

    raise();

    expect(currentSession().file.getState().error).toBe('Failed to save: same');
    expect(useOpenStore.getState().error).toBeNull();
    expect(useOpenStore.getState().errorCard).toBe(false);
  });
});
