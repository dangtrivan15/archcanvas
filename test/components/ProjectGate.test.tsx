import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useFileStore, setFilePicker } from '@/store/fileStore';
import { ProjectGate } from '@/components/layout/ProjectGate';
import { getHandle, removeHandle, requestHandlePermission } from '@/platform/handleStore';
import { useUiStore } from '@/store/uiStore';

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

beforeEach(() => {
  useFileStore.setState({
    project: null,
    dirtyCanvases: new Set(),
    status: 'idle',
    error: null,
    fs: null,
    recentProjects: [],
  });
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
    render(<ProjectGate />);
    expect(screen.getByText('ArchCanvas')).toBeInTheDocument();
    expect(
      screen.getByText(/open a project folder to get started/i),
    ).toBeInTheDocument();
  });

  it('renders Open… button with keyboard hint', () => {
    render(<ProjectGate />);
    const openBtn = screen.getByRole('button', { name: /open…/i });
    expect(openBtn).toBeInTheDocument();
    expect(openBtn.textContent).toContain('\u2318');
    expect(openBtn.textContent).toContain('O');
  });

  // -------------------------------------------------------------------------
  // Error state
  // -------------------------------------------------------------------------

  it('shows error banner when status is error', () => {
    useFileStore.setState({ status: 'error', error: 'File not found: .archcanvas/main.yaml' });

    render(<ProjectGate />);
    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent('Failed to load project');
    expect(alert).toHaveTextContent('File not found: .archcanvas/main.yaml');
  });

  it('does not show error banner when status is idle', () => {
    render(<ProjectGate />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Loading state
  // -------------------------------------------------------------------------

  it('shows loading indicator when status is loading', () => {
    useFileStore.setState({ status: 'loading' });

    render(<ProjectGate />);
    expect(screen.getByText(/loading project/i)).toBeInTheDocument();
  });

  it('disables button when loading', () => {
    useFileStore.setState({ status: 'loading' });

    render(<ProjectGate />);
    expect(screen.getByRole('button', { name: /open…/i })).toBeDisabled();
  });

  // -------------------------------------------------------------------------
  // Button clicks
  // -------------------------------------------------------------------------

  it('calls fileStore.open() when Open… is clicked', () => {
    const openSpy = vi.fn();
    useFileStore.setState({ open: openSpy } as any);

    render(<ProjectGate />);
    fireEvent.click(screen.getByRole('button', { name: /open…/i }));

    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  // -------------------------------------------------------------------------
  // Web restore from a stored folder handle (?recent=<key>)
  // -------------------------------------------------------------------------

  it('does not open anything when there are no URL params', async () => {
    const openProjectMock = vi.fn();
    const openMock = vi.fn();
    useFileStore.setState({ openProject: openProjectMock, open: openMock } as any);

    render(<ProjectGate />);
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
    useFileStore.setState({ openPickedFolder } as any);
    window.history.replaceState({}, '', '/?open=open%3Aabc');

    render(<ProjectGate />);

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
    useFileStore.setState({ openPickedFolder } as any);
    window.history.replaceState({}, '', '/?open=open%3Agone');

    render(<ProjectGate />);

    await waitFor(() =>
      expect(useFileStore.getState().error).toBe('The folder to open did not reach this tab. Choose it again with Open….'),
    );
    expect(openPickedFolder).not.toHaveBeenCalled();
  });

  it('no longer opens a picker on load for ?action=open (a tab can only show one after a click)', async () => {
    const openMock = vi.fn();
    useFileStore.setState({ open: openMock } as any);
    window.history.replaceState({}, '', '/?action=open');

    render(<ProjectGate />);
    await Promise.resolve();

    expect(openMock).not.toHaveBeenCalled();
  });

  it('says when part of the app could not load since the page opened, with a reload', async () => {
    useUiStore.setState({ appUpdated: true });
    render(<ProjectGate />);
    expect(screen.getByText(/Part of ArchCanvas couldn't load: it was updated since this page opened/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    useUiStore.setState({ appUpdated: false });
  });

  it('shows an error that left the start screen as it was (an Open Recent failure), until dismissed', async () => {
    useFileStore.setState({ status: 'idle', error: 'Permission denied. Please try again.' });
    render(<ProjectGate />);
    expect(screen.getByText('Permission denied. Please try again.')).toBeTruthy();
    expect(screen.queryByText('Failed to load project')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(useFileStore.getState().error).toBeNull();
  });

  it('reopens the stored folder handle for ?recent=<key> after permission is granted', async () => {
    const handle = { name: 'proj' };
    mockGetHandle.mockResolvedValue(handle as any);
    mockRequestPermission.mockResolvedValue('granted');
    const openProjectMock = vi.fn().mockResolvedValue(undefined);
    useFileStore.setState({ openProject: openProjectMock } as any);
    window.history.replaceState({}, '', '/?recent=my-key');

    render(<ProjectGate />);

    await waitFor(() => expect(openProjectMock).toHaveBeenCalledTimes(1));
    expect(mockGetHandle).toHaveBeenCalledWith('my-key');
    expect(mockRequestPermission).toHaveBeenCalledWith(handle);
    expect(openProjectMock.mock.calls[0][0].fs.handle).toBe(handle);
  });

  it('reports a missing handle for ?recent=<key>', async () => {
    mockGetHandle.mockResolvedValue(undefined as any);
    const openProjectMock = vi.fn();
    useFileStore.setState({ openProject: openProjectMock } as any);
    window.history.replaceState({}, '', '/?recent=gone');

    render(<ProjectGate />);

    await waitFor(() =>
      expect(useFileStore.getState().error).toBe('Recent project no longer accessible.'),
    );
    expect(openProjectMock).not.toHaveBeenCalled();
  });

  it('reports a denied permission for ?recent=<key>', async () => {
    mockGetHandle.mockResolvedValue({} as any);
    mockRequestPermission.mockResolvedValue('denied');
    const openProjectMock = vi.fn();
    useFileStore.setState({ openProject: openProjectMock } as any);
    window.history.replaceState({}, '', '/?recent=denied-key');

    render(<ProjectGate />);

    await waitFor(() =>
      expect(useFileStore.getState().error).toBe('Permission denied for this project folder.'),
    );
    expect(openProjectMock).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Browser-support gate
  // -------------------------------------------------------------------------

  describe('browser-support gate', () => {
    it('shows the unsupported panel and hides Open when the File System Access API is missing', () => {
      // Simulate a non-Chromium browser (Safari/Firefox/mobile) with no picker.
      delete (window as any).showDirectoryPicker;

      render(<ProjectGate />);

      expect(
        screen.getByText(
          'ArchCanvas needs a Chromium-based browser (Chrome, Edge, or Brave).',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /open…/i }),
      ).not.toBeInTheDocument();
    });
  });
});
