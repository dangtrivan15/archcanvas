import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { InstallNodeDefDialog } from '@/components/InstallNodeDefDialog';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import type { RemoteNodeDefSummary } from '@/core/registry/remoteRegistry';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../helpers/session';

// ---------------------------------------------------------------------------
// Store mocks
// ---------------------------------------------------------------------------

const mockClose = vi.fn();
const mockInstallRemoteNodeDef = vi.fn();
const mockFs = {};

const aSummary: RemoteNodeDefSummary = {
  namespace: 'acme',
  name: 'widget',
  latestVer: '1.2.3',
  displayName: 'Widget',
  description: 'A reusable widget component.',
  tags: [],
  downloadCount: 0,
};

let uiState = {
  showInstallNodeDefDialog: true,
  pendingInstall: aSummary as RemoteNodeDefSummary | null,
  closeInstallNodeDefDialog: mockClose,
};

let fileState = {
  fs: mockFs as object | null,
  projectPath: '/test/project',
  source: null as { capabilities: { write: boolean } } | null,
};

vi.mock('@/store/uiStore', () => ({
  useUiStore: vi.fn((selector: (s: typeof uiState) => unknown) => selector(uiState)),
}));

let registryState = {
  builtinKeys: new Set<string>(),
};

function setRegistryState(patch: Partial<typeof registryState>) {
  registryState = { ...registryState, ...patch };
}

vi.mock('@/store/registryStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/store/registryStore')>(),
  useRegistryStore: vi.fn((selector?: (s: typeof registryState) => unknown) =>
    selector ? selector(registryState) : registryState,
  ),
}));

vi.mock('@/shell/registryService', () => ({
  installRemoteNodeDef: (...args: unknown[]) => mockInstallRemoteNodeDef(...args),
}));

vi.mock('@/store/fileStore', () => ({
  useFileStore: vi.fn((selector: (s: typeof fileState) => unknown) => selector(fileState)),
}));

// ---------------------------------------------------------------------------
// Mock Radix / shadcn Dialog components to avoid portal/animation complexity
// ---------------------------------------------------------------------------
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children, onOpenChange }: { open: boolean; children: React.ReactNode; onOpenChange?: (v: boolean) => void }) =>
    open ? <div data-testid="dialog" onKeyDown={(e) => e.key === 'Escape' && onOpenChange?.(false)}>{children}</div> : null,
  DialogContent: ({ children, className }: { children: React.ReactNode; className?: string }) =>
    <div className={className}>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) =>
    <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) =>
    <h2 data-testid="dialog-title">{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) =>
    <p data-testid="dialog-description">{children}</p>,
  DialogFooter: ({ children }: { children: React.ReactNode }) =>
    <div data-testid="dialog-footer">{children}</div>,
}));

vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    onClick,
    disabled,
    ...props
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    disabled?: boolean;
    [key: string]: unknown;
  }) => (
    <button onClick={onClick} disabled={disabled} {...props}>
      {children}
    </button>
  ),
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

// ---------------------------------------------------------------------------
// Helpers to reassign reactive mocks
// ---------------------------------------------------------------------------

function setUiState(patch: Partial<typeof uiState>) {
  uiState = { ...uiState, ...patch };
}

function setFileState(patch: Partial<typeof fileState>) {
  fileState = { ...fileState, ...patch };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InstallNodeDefDialog', () => {
  beforeEach(() => {
    mockClose.mockClear();
    mockInstallRemoteNodeDef.mockReset();
    uiState = {
      showInstallNodeDefDialog: true,
      pendingInstall: aSummary,
      closeInstallNodeDefDialog: mockClose,
    };
    fileState = {
      fs: mockFs,
      projectPath: '/test/project',
      source: null,
    };
    useConnectivityStore.setState({ online: true });
    registryState = { builtinKeys: new Set<string>() };
  });

  // ----- Open / close rendering -----

  it('renders when open is true', () => {
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.getByTestId('dialog')).toBeTruthy();
    expect(screen.getByTestId('dialog-title').textContent).toBe('Install Community NodeDef');
  });

  it('does not render when open is false', () => {
    setUiState({ showInstallNodeDefDialog: false });
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.queryByTestId('dialog')).toBeNull();
  });

  // ----- Summary display -----

  it('displays namespace, name, version from summary', () => {
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.getByText('acme/widget')).toBeTruthy();
    expect(screen.getByText('v1.2.3')).toBeTruthy();
  });

  it('displays displayName and description when present', () => {
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.getByText('Widget')).toBeTruthy();
    expect(screen.getByText('A reusable widget component.')).toBeTruthy();
  });

  it('keeps summary visible during close animation (ref persists after pendingInstall → null)', () => {
    const { rerender } = renderInSession(<InstallNodeDefDialog />, session);
    // Dialog is still open but pendingInstall has been cleared (simulates mid-animation state)
    setUiState({ pendingInstall: null });
    rerender(<InstallNodeDefDialog />);
    // displaySummary should be the last non-null summary (from summaryRef.current)
    expect(screen.getByText('acme/widget')).toBeTruthy();
  });

  // ----- Confirm — success path -----

  it('calls installRemoteNodeDef with correct args on confirm', async () => {
    mockInstallRemoteNodeDef.mockResolvedValue(undefined);
    renderInSession(<InstallNodeDefDialog />, session);

    await act(async () => {
      fireEvent.click(screen.getByTestId('install-nodedef-confirm'));
    });

    expect(mockInstallRemoteNodeDef).toHaveBeenCalledWith(expect.anything(), mockFs, aSummary);
    // The session in context (compared by identity: a deep compare would build its stores).
    expect(mockInstallRemoteNodeDef.mock.lastCall?.[0]).toBe(session);
  });

  it('shows official status and automatic updates', () => {
    setUiState({ pendingInstall: { ...aSummary, isOfficial: true } });
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.getByTestId('dialog-title').textContent).toBe('Install Official NodeDef');
    expect(screen.getByTestId('dialog-description').textContent).toContain('automatically');
  });

  it('reports missing job types after a successful community install', async () => {
    const def = {
      kind: 'NodeDef' as const, apiVersion: 'v1' as const,
      metadata: { ...aSummary, version: '1.2.3', displayName: 'Widget', description: 'widget', icon: 'Database', shape: 'rectangle' as const },
      spec: { implements: ['acme/store'] },
    };
    session.types.setState({ resolve: key => key === 'acme/widget' ? def : undefined });
    mockInstallRemoteNodeDef.mockResolvedValue(undefined);
    renderInSession(<InstallNodeDefDialog />, session);
    await act(async () => { fireEvent.click(screen.getByTestId('install-nodedef-confirm')); });
    expect(screen.getByText('archcanvas install acme/store --include-community')).toBeTruthy();
    fireEvent.click(screen.getByText('Done'));
    expect(mockClose).toHaveBeenCalledOnce();
  });

  it('calls close after successful install', async () => {
    mockInstallRemoteNodeDef.mockResolvedValue(undefined);
    renderInSession(<InstallNodeDefDialog />, session);

    await act(async () => {
      fireEvent.click(screen.getByTestId('install-nodedef-confirm'));
    });

    expect(mockClose).toHaveBeenCalledOnce();
  });

  it('shows "Installing…" while install is in progress', async () => {
    let resolveInstall!: () => void;
    mockInstallRemoteNodeDef.mockReturnValue(new Promise<void>((r) => { resolveInstall = r; }));
    renderInSession(<InstallNodeDefDialog />, session);

    act(() => { fireEvent.click(screen.getByTestId('install-nodedef-confirm')); });

    expect(screen.getByTestId('install-nodedef-confirm').textContent).toBe('Installing…');

    // Resolve to avoid state-update-after-unmount warnings
    await act(async () => { resolveInstall(); });
  });

  // ----- Confirm — failure path -----

  it('shows error message when install fails', async () => {
    mockInstallRemoteNodeDef.mockRejectedValue(new Error('Network error'));
    renderInSession(<InstallNodeDefDialog />, session);

    await act(async () => {
      fireEvent.click(screen.getByTestId('install-nodedef-confirm'));
    });

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Network error');
  });

  it('resets installing to false after failed install', async () => {
    mockInstallRemoteNodeDef.mockRejectedValue(new Error('boom'));
    renderInSession(<InstallNodeDefDialog />, session);

    await act(async () => {
      fireEvent.click(screen.getByTestId('install-nodedef-confirm'));
    });

    // Button should be back to "Install" (not "Installing…")
    expect(screen.getByTestId('install-nodedef-confirm').textContent).toBe('Install');
  });

  it('does not close on failure', async () => {
    mockInstallRemoteNodeDef.mockRejectedValue(new Error('boom'));
    renderInSession(<InstallNodeDefDialog />, session);

    await act(async () => {
      fireEvent.click(screen.getByTestId('install-nodedef-confirm'));
    });

    expect(mockClose).not.toHaveBeenCalled();
  });

  // ----- Stale-error reset on reopen -----

  it('resets stale error when dialog reopens', async () => {
    mockInstallRemoteNodeDef.mockRejectedValue(new Error('old error'));
    const { rerender } = renderInSession(<InstallNodeDefDialog />, session);

    // Trigger failure
    await act(async () => {
      fireEvent.click(screen.getByTestId('install-nodedef-confirm'));
    });
    expect(screen.getByRole('alert').textContent).toBe('old error');

    // Simulate dialog close then reopen
    setUiState({ showInstallNodeDefDialog: false });
    rerender(<InstallNodeDefDialog />);

    setUiState({ showInstallNodeDefDialog: true });
    await act(async () => {
      rerender(<InstallNodeDefDialog />);
    });

    // Error should be gone
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // ----- Disabled states -----

  it('disables confirm button when fs is null', () => {
    setFileState({ fs: null });
    renderInSession(<InstallNodeDefDialog />, session);
    const btn = screen.getByTestId('install-nodedef-confirm') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  // ----- Built-in override warning -----

  it('does NOT show override warning when key does not collide with a built-in', () => {
    setRegistryState({ builtinKeys: new Set() });
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.queryByTestId('install-override-warning')).toBeNull();
  });

  it('shows override warning when key collides with a built-in', () => {
    setRegistryState({ builtinKeys: new Set(['acme/widget']) });
    renderInSession(<InstallNodeDefDialog />, session);
    const warning = screen.getByTestId('install-override-warning');
    expect(warning).toBeTruthy();
    expect(warning.textContent).toMatch(/built-in/i);
    expect(warning.textContent).toMatch(/override/i);
  });

  it('confirm button label changes to "Override and Install" on collision', () => {
    setRegistryState({ builtinKeys: new Set(['acme/widget']) });
    renderInSession(<InstallNodeDefDialog />, session);
    expect(screen.getByTestId('install-nodedef-confirm').textContent).toBe('Override and Install');
  });
});

describe('InstallNodeDefDialog — offline and view only', () => {
  beforeEach(() => {
    mockInstallRemoteNodeDef.mockReset();
    uiState = { showInstallNodeDefDialog: true, pendingInstall: aSummary, closeInstallNodeDefDialog: mockClose };
    fileState = { fs: mockFs, projectPath: '/test/project', source: null };
    registryState = { builtinKeys: new Set<string>() };
    useConnectivityStore.setState({ online: true });
  });
  afterEach(() => {
    useConnectivityStore.setState({ online: true });
  });

  it('offline: confirm is disabled with "Needs a connection" and installs nothing', () => {
    useConnectivityStore.setState({ online: false });
    renderInSession(<InstallNodeDefDialog />, session);
    const confirm = screen.getByTestId('install-nodedef-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(screen.getByTestId('install-blocked-reason').textContent).toBe(NEEDS_CONNECTION);
    fireEvent.click(confirm);
    expect(mockInstallRemoteNodeDef).not.toHaveBeenCalled();
  });

  it('back online: confirm is enabled again, with no reason', () => {
    useConnectivityStore.setState({ online: false });
    renderInSession(<InstallNodeDefDialog />, session);
    act(() => useConnectivityStore.setState({ online: true }));
    expect((screen.getByTestId('install-nodedef-confirm') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('install-blocked-reason')).toBeNull();
  });

  it('view-only: confirm is disabled with the view-only text, which wins over offline', () => {
    fileState = { ...fileState, source: { capabilities: { write: false } } };
    useConnectivityStore.setState({ online: false });
    renderInSession(<InstallNodeDefDialog />, session);
    expect((screen.getByTestId('install-nodedef-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('install-blocked-reason').textContent).toBe(VIEW_ONLY_TEXT);
  });
});
