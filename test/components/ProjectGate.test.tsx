import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useOpenStore, setFilePicker, setSnapshotStore, type RecentProject } from '@/shell/openStore';
import { createSnapshotStore, memorySnapshotRoot, selectProjectFiles, type CopyMeta } from '@/shell/snapshot';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { clockTime } from '@/lib/relativeTime';
import { pick } from '../shell/snapshot/pickedFiles';
import { ProjectGate } from '@/components/layout/ProjectGate';
import { getHandle, removeHandle, requestHandlePermission } from '@/platform/handleStore';
import { useUiStore } from '@/store/uiStore';
import { currentSession } from '@/shell/currentSession';
import { renderInSession } from '../helpers/session';

// Mock the stored-folder-handle store (web Open Recent)
vi.mock('@/platform/handleStore', () => ({
  getHandle: vi.fn(),
  removeHandle: vi.fn().mockResolvedValue(undefined),
  requestHandlePermission: vi.fn(),
}));

// Mock the web filesystem — use a class so `new WebFileSystem(handle)` works
vi.mock('@/platform/webFileSystem', () => ({
  WebFileSystem: class MockWebFileSystem {
    handle: unknown;
    constructor(handle: unknown) { this.handle = handle; }
    getName() { return 'proj'; }
  },
}));

const mockGetHandle = vi.mocked(getHandle);
const mockRequestPermission = vi.mocked(requestHandlePermission);

// ---------------------------------------------------------------------------
// Reset store between tests
// ---------------------------------------------------------------------------

// Preserve any real descriptor so we can restore it after the suite.
const originalPickerDescriptor = Object.getOwnPropertyDescriptor(
  window,
  'showDirectoryPicker',
);

// Tests replace actions with spies; each test starts from the real ones (the stores' initial state).
const initialOpenState = useOpenStore.getState();

beforeEach(() => {
  currentSession().file.setState(currentSession().file.getInitialState(), true);
  useOpenStore.setState(initialOpenState, true);
  currentSession().file.setState({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
    fs: null,
  });
  useOpenStore.setState({ recentProjects: [] });
  setFilePicker(null);
  // Default to the SUPPORTED (Chromium) path so the gate renders the
  // Open button + Recent list — the assumption every test below relies on.
  (window as any).showDirectoryPicker = () => Promise.resolve();
  // Reset mocks
  mockGetHandle.mockReset();
  mockRequestPermission.mockReset();
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
  if (originalPickerDescriptor) {
    Object.defineProperty(window, 'showDirectoryPicker', originalPickerDescriptor);
  } else {
    delete (window as any).showDirectoryPicker;
  }
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

describe('ProjectGate', () => {
  it('renders heading and description', () => {
    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByText('ArchCanvas')).toBeInTheDocument();
    expect(
      screen.getByText(/open a project folder to get started/i),
    ).toBeInTheDocument();
  });

  it('renders Open… button with keyboard hint', () => {
    renderInSession(<ProjectGate />, currentSession());
    const openBtn = screen.getByRole('button', { name: /open…/i });
    expect(openBtn).toBeInTheDocument();
    expect(openBtn.textContent).toContain('\u2318');
    expect(openBtn.textContent).toContain('O');
  });

  // -------------------------------------------------------------------------
  // Error state
  // -------------------------------------------------------------------------

  it('shows error banner when status is error', () => {
    currentSession().file.setState({ status: 'error', error: 'File not found: archcanvas/main.yaml' });

    renderInSession(<ProjectGate />, currentSession());
    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent('File not found: archcanvas/main.yaml');
  });

  it('does not show error banner when status is idle', () => {
    renderInSession(<ProjectGate />, currentSession());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Loading state
  // -------------------------------------------------------------------------

  it('shows loading indicator when status is loading', () => {
    currentSession().file.setState({ status: 'loading' });

    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByText(/loading project/i)).toBeInTheDocument();
  });

  it('disables button when loading', () => {
    currentSession().file.setState({ status: 'loading' });

    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByRole('button', { name: /open…/i })).toBeDisabled();
  });

  // -------------------------------------------------------------------------
  // Button clicks
  // -------------------------------------------------------------------------

  it('calls fileStore.open() when Open… is clicked', () => {
    const openSpy = vi.fn();
    useOpenStore.setState({ open: openSpy } as any);

    renderInSession(<ProjectGate />, currentSession());
    fireEvent.click(screen.getByRole('button', { name: /open…/i }));

    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  // -------------------------------------------------------------------------
  // Web restore from a stored folder handle (?recent=<key>)
  // -------------------------------------------------------------------------

  it('does not open anything when there are no URL params', async () => {
    const openProjectMock = vi.fn();
    const openMock = vi.fn();
    currentSession().file.setState({ openProject: openProjectMock } as any);
    useOpenStore.setState({ open: openMock } as any);

    renderInSession(<ProjectGate />, currentSession());
    await Promise.resolve();

    expect(openProjectMock).not.toHaveBeenCalled();
    expect(openMock).not.toHaveBeenCalled();
    expect(mockGetHandle).not.toHaveBeenCalled();
  });

  it('opens the folder another tab handed over in ?open=<key>, then forgets the key', async () => {
    const handle = { name: 'proj' };
    mockGetHandle.mockResolvedValue(handle as any);
    mockRequestPermission.mockResolvedValue('granted');
    const openPickedFolder = vi.fn().mockResolvedValue(undefined);
    useOpenStore.setState({ openPickedFolder } as any);
    window.history.replaceState({}, '', '/?open=open%3Aabc');

    renderInSession(<ProjectGate />, currentSession());

    await waitFor(() => expect(openPickedFolder).toHaveBeenCalledTimes(1));
    expect(mockGetHandle).toHaveBeenCalledWith('open:abc');
    expect(vi.mocked(removeHandle)).toHaveBeenCalledWith('open:abc');
    expect(mockRequestPermission).toHaveBeenCalledWith(handle);
    expect(openPickedFolder.mock.calls[0][0].fs.handle).toBe(handle);
    expect(window.location.search).toBe('');
  });

  it('reports a folder that was not handed over for ?open=<key>', async () => {
    mockGetHandle.mockResolvedValue(null);
    const openPickedFolder = vi.fn();
    useOpenStore.setState({ openPickedFolder } as any);
    window.history.replaceState({}, '', '/?open=open%3Agone');

    renderInSession(<ProjectGate />, currentSession());

    await waitFor(() =>
      expect(useOpenStore.getState().error).toBe('The folder to open did not reach this tab. Choose it again with Open….'),
    );
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load project');
    expect(openPickedFolder).not.toHaveBeenCalled();
  });

  it('no longer opens a picker on load for ?action=open (a tab can only show one after a click)', async () => {
    const openMock = vi.fn();
    useOpenStore.setState({ open: openMock } as any);
    window.history.replaceState({}, '', '/?action=open');

    renderInSession(<ProjectGate />, currentSession());
    await Promise.resolve();

    expect(openMock).not.toHaveBeenCalled();
  });

  it('says when part of the app could not load since the page opened, with a reload', async () => {
    useUiStore.setState({ appUpdated: true });
    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByText(/Part of ArchCanvas couldn't load: it was updated since this page opened/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    useUiStore.setState({ appUpdated: false });
  });

  it('shows an error that left the start screen as it was (an Open Recent failure), until dismissed', async () => {
    useOpenStore.setState({ error: 'Permission denied. Please try again.' });
    renderInSession(<ProjectGate />, currentSession());
    expect(screen.getByText('Permission denied. Please try again.')).toBeTruthy();
    expect(screen.queryByText('Failed to load project')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(useOpenStore.getState().error).toBeNull();
  });

  it('reopens the stored folder handle for ?recent=<key> after permission is granted', async () => {
    const handle = { name: 'proj' };
    mockGetHandle.mockResolvedValue(handle as any);
    mockRequestPermission.mockResolvedValue('granted');
    const openProjectMock = vi.fn().mockResolvedValue(undefined);
    currentSession().file.setState({ openProject: openProjectMock } as any);
    window.history.replaceState({}, '', '/?recent=my-key');

    renderInSession(<ProjectGate />, currentSession());

    await waitFor(() => expect(openProjectMock).toHaveBeenCalledTimes(1));
    expect(mockGetHandle).toHaveBeenCalledWith('my-key');
    expect(mockRequestPermission).toHaveBeenCalledWith(handle);
    expect(openProjectMock.mock.calls[0][0].fs.handle).toBe(handle);
  });

  it('reports a missing handle for ?recent=<key>', async () => {
    mockGetHandle.mockResolvedValue(undefined as any);
    const openProjectMock = vi.fn();
    currentSession().file.setState({ openProject: openProjectMock } as any);
    window.history.replaceState({}, '', '/?recent=gone');

    renderInSession(<ProjectGate />, currentSession());

    await waitFor(() =>
      expect(useOpenStore.getState().error).toBe('Recent project no longer accessible.'),
    );
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load project');
    expect(openProjectMock).not.toHaveBeenCalled();
  });

  it('reports a denied permission for ?recent=<key>', async () => {
    mockGetHandle.mockResolvedValue({} as any);
    mockRequestPermission.mockResolvedValue('denied');
    const openProjectMock = vi.fn();
    currentSession().file.setState({ openProject: openProjectMock } as any);
    window.history.replaceState({}, '', '/?recent=denied-key');

    renderInSession(<ProjectGate />, currentSession());

    await waitFor(() =>
      expect(useOpenStore.getState().error).toBe('Permission denied for this project folder.'),
    );
    expect(useOpenStore.getState().errorCard).toBe(true);
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load project');
    expect(openProjectMock).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Browser-support gate
  // -------------------------------------------------------------------------

  describe('without folder access (Safari, Firefox, every iPad browser)', () => {
    // A local time, so "today" is the viewer's day.
    const NOW = new Date(2026, 11, 20, 14, 5, 50).getTime();
    const copyEntry = (copyId: string, copiedAt: number, name = 'Shop'): RecentProject => ({
      name,
      path: `copy:${copyId}`,
      kind: 'copy',
      copyId,
      copiedAt,
      lastOpened: new Date(copiedAt).toISOString(),
    });

    /** A copy entry's "view only · copied …" line, whose time is kept on one line in its own span. */
    const label = (text: string) => screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === text);

    beforeEach(() => {
      // A browser with no folder picker (Safari, Firefox, iPad).
      delete (window as any).showDirectoryPicker;
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
    });
    afterEach(() => vi.restoreAllMocks());

    it('shows "Open a folder to view", what it does, and the Home Screen note', () => {
      renderInSession(<ProjectGate />, currentSession());

      expect(screen.getByRole('button', { name: 'Open a folder to view' })).toBeInTheDocument();
      expect(
        screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === "ArchCanvas copies the project's archcanvas files and opens them view only."),
      ).toBeInTheDocument();
      expect(screen.getByText('Adding ArchCanvas to the Home Screen keeps copies longer.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^open…/i })).not.toBeInTheDocument();
      expect(screen.queryByText(/isn't supported/)).not.toBeInTheDocument();
    });

    it('Open a folder to view opens the hidden folder input', () => {
      const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
      const { container } = renderInSession(<ProjectGate />, currentSession());
      const input = container.querySelector('input[type="file"][webkitdirectory][multiple]') as HTMLInputElement;
      expect(input).not.toBeNull();
      expect(input.hidden).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Open a folder to view' }));

      expect(click).toHaveBeenCalledTimes(1);
      expect(click.mock.contexts[0]).toBe(input);
    });

    it('the folder chosen in the input is copied, and the input is ready for the same folder again', () => {
      const pickCopy = vi.fn().mockResolvedValue(undefined);
      useOpenStore.setState({ pickCopy } as any);
      const { container } = renderInSession(<ProjectGate />, currentSession());
      const input = container.querySelector('input[webkitdirectory]') as HTMLInputElement;
      const files = [new File(['x'], 'main.yaml')];
      Object.defineProperty(input, 'files', { value: files, configurable: true });

      fireEvent.change(input);

      expect(pickCopy).toHaveBeenCalledWith(files);
      expect(input.value).toBe('');
    });

    it('a copy in Recent says when it was copied, opens with no pick, and can be removed', () => {
      const openCopy = vi.fn().mockResolvedValue(undefined);
      const removeCopy = vi.fn().mockResolvedValue(undefined);
      const openRecent = vi.fn();
      useOpenStore.setState({
        openCopy,
        removeCopy,
        openRecent,
        recentProjects: [copyEntry('c2', NOW - 2 * 3_600_000), copyEntry('c1', NOW - 3 * 86_400_000, 'Docs')] });

      renderInSession(<ProjectGate />, currentSession());

      expect(label('view only · copied 2 h ago')).toBeInTheDocument();
      expect(label('view only · copied 3 d ago')).toBeInTheDocument();
      // The exact time is on the entry too.
      expect(label('view only · copied 2 h ago').closest('button')).toHaveAttribute(
        'title',
        `Copied ${new Date(NOW - 2 * 3_600_000).toLocaleString()}`,
      );
      fireEvent.click(label('view only · copied 2 h ago'));
      expect(openCopy).toHaveBeenCalledWith('c2');
      expect(openRecent).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Remove Docs, copied 3 d ago' }));
      expect(removeCopy).toHaveBeenCalledWith('c1');
      expect(openCopy).toHaveBeenCalledTimes(1);
    });

    it('two copies of one project made within the same minute show their copy times; a copy with its own name keeps "ago"', () => {
      const first = NOW - 30_000;
      const second = NOW - 5_000;
      useOpenStore.setState({ recentProjects: [copyEntry('c2', second), copyEntry('c1', first), copyEntry('c0', NOW - 2 * 3_600_000, 'Docs')] });

      renderInSession(<ProjectGate />, currentSession());

      const labels = screen.getAllByText((_, el) => el?.tagName === 'SPAN' && /^view only · copied /.test(el.textContent ?? '') && el.children.length === 1).map((el) => el.textContent);
      expect(labels).toEqual([
        `view only · copied ${clockTime(second, NOW)}`,
        `view only · copied ${clockTime(first, NOW)}`,
        'view only · copied 2 h ago',
      ]);
      expect(labels[0]).toMatch(/^view only · copied today \d/);
      expect(labels[0]).not.toBe(labels[1]);
      // The remove controls tell them apart the same way.
      expect(screen.getByRole('button', { name: `Remove Shop, copied ${clockTime(first, NOW)}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Remove Shop, copied ${clockTime(second, NOW)}` })).toBeInTheDocument();
    });

    it('a recent with no kind is a folder, opened as today', () => {
      (window as any).showDirectoryPicker = () => Promise.resolve();
      const openRecent = vi.fn();
      const openCopy = vi.fn();
      useOpenStore.setState({
        openCopy,
        openRecent,
        recentProjects: [{ name: 'Old', path: 'old-folder', lastOpened: '2026-01-01T00:00:00.000Z' }] });

      renderInSession(<ProjectGate />, currentSession());
      fireEvent.click(screen.getByText('old-folder'));

      expect(openRecent).toHaveBeenCalledWith('old-folder');
      expect(openCopy).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    });

    it('the same project picked again asks "Replace the copy of …?" with Replace and Keep both', () => {
      const resolveReplace = vi.fn().mockResolvedValue(undefined);
      const existing = { id: 'c1', name: 'Shop', copiedAt: NOW - 2 * 3_600_000, files: 1 };
      useOpenStore.setState({ resolveReplace, pendingReplace: { name: 'Shop', existing: [existing] } } as any);

      renderInSession(<ProjectGate />, currentSession());

      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent('Replace the copy of Shop?');
      // Which copy Replace overwrites, by its date.
      expect(dialog).toHaveTextContent('Replace updates the copy made 2 h ago to the folder you picked.');
      fireEvent.click(screen.getByRole('button', { name: 'Keep both' }));
      expect(resolveReplace).toHaveBeenCalledWith('keep-both');
      expect(resolveReplace).toHaveBeenCalledTimes(1);
    });

    it('the prompt has a Cancel a tap can reach, focused first', () => {
      const resolveReplace = vi.fn().mockResolvedValue(undefined);
      const existing = { id: 'c1', name: 'Shop', copiedAt: NOW, files: 1 };
      useOpenStore.setState({ resolveReplace, pendingReplace: { name: 'Shop', existing: [existing] } } as any);

      renderInSession(<ProjectGate />, currentSession());
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      expect(cancel).toHaveFocus();
      fireEvent.click(cancel);

      expect(resolveReplace).toHaveBeenCalledWith('cancel');
      expect(resolveReplace).toHaveBeenCalledTimes(1);
    });

    it('tapping Cancel in the prompt changes nothing', async () => {
      const records = new Map<string, CopyMeta>();
      const root = new InMemoryFileSystem('origin');
      const store = createSnapshotStore({
        root: async () => memorySnapshotRoot(root),
        meta: {
          get: async (id) => records.get(id),
          put: async (m) => void records.set(m.id, { ...m }),
          delete: async (id) => void records.delete(id),
          list: async () => [...records.values()],
        },
        ensure: { fetch: (() => Promise.reject(new Error('offline'))) as typeof fetch, tokenFor: async () => undefined },
      });
      setSnapshotStore(store);
      const main = 'apiVersion: archcanvas/v1\nproject: { name: Shop }\nnodes:\n  - { id: api, type: compute/service }\n';
      const sel = await selectProjectFiles(pick({ 'shop/archcanvas/main.yaml': main }));
      if (!sel.ok) throw new Error(sel.reason);
      const first = await store.create(sel);

      try {
        renderInSession(<ProjectGate />, currentSession());
        await act(() =>
          useOpenStore.getState().pickCopy(pick({ 'shop/archcanvas/main.yaml': `${main}  - { id: db, type: data/database }\n` })),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        expect(useOpenStore.getState().pendingReplace).toBeNull();
        expect(await store.list()).toEqual([first]);
        expect(await root.readFile(`snapshots/${first.id}/archcanvas/main.yaml`)).toBe(main);
        expect(useOpenStore.getState().recentProjects).toEqual([]);
        expect(currentSession().file.getState().project).toBeNull();
        expect(currentSession().file.getState().status).toBe('idle');
      } finally {
        setSnapshotStore(null);
      }
    });

    it('with several copies, the prompt gives the clock time of the newest, the one Replace refreshes', () => {
      const newest = { id: 'c2', name: 'Shop', copiedAt: NOW - 5_000, files: 1 };
      const older = { id: 'c1', name: 'Shop', copiedAt: NOW - 30_000, files: 1 };
      useOpenStore.setState({ pendingReplace: { name: 'Shop', existing: [newest, older] } } as any);

      renderInSession(<ProjectGate />, currentSession());

      expect(screen.getByRole('alertdialog')).toHaveTextContent(
        `There are 2 copies. Replace updates the newest, made ${clockTime(newest.copiedAt, NOW)}, to the folder you picked.`,
      );
    });

    it('Replace in the prompt replaces', () => {
      const resolveReplace = vi.fn().mockResolvedValue(undefined);
      const existing = { id: 'c1', name: 'Shop', copiedAt: NOW, files: 1 };
      useOpenStore.setState({ resolveReplace, pendingReplace: { name: 'Shop', existing: [existing] } } as any);

      renderInSession(<ProjectGate />, currentSession());
      fireEvent.click(screen.getByRole('button', { name: 'Replace' }));

      expect(resolveReplace).toHaveBeenCalledWith('replace');
      expect(resolveReplace).toHaveBeenCalledTimes(1);
    });
  });

  describe('with folder access (Chrome, Edge, Brave)', () => {
    it('shows Open… as today, and no copy button', () => {
      renderInSession(<ProjectGate />, currentSession());
      expect(screen.getByRole('button', { name: /^open…/i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open a folder to view' })).not.toBeInTheDocument();
      expect(screen.queryByText(/Home Screen/)).not.toBeInTheDocument();
    });
  });
});
