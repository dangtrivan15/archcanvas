import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { InstalledTab } from '@/components/registry/InstalledTab';
import type { FileSystem } from '@/platform/fileSystem';
import { NEEDS_CONNECTION, useConnectivityStore } from '@/store/connectivityStore';
import { VIEW_ONLY_TEXT } from '@/platform/projectSource';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../helpers/session';

// ---------------------------------------------------------------------------
// Icon mocks
// ---------------------------------------------------------------------------
vi.mock('lucide-react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RefreshCw: ({ className }: { className?: string }) => <span data-testid="icon-refresh" className={className} />,
  AlertTriangle: ({ className }: { className?: string }) => <span data-testid="icon-alert" className={className} />,
  ArrowLeftRight: ({ className }: { className?: string }) => <span data-testid="icon-override" className={className} />,
  Layers: ({ className }: { className?: string }) => <span data-testid="icon-layers" className={className} />,
  Trash2: ({ className }: { className?: string }) => <span data-testid="icon-trash" className={className} />,
  X: ({ className }: { className?: string }) => <span data-testid="icon-x" className={className} />,
  XIcon: ({ className }: { className?: string }) => <span data-testid="icon-x" className={className} />,
}));

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
let authState = { isAuthenticated: false, username: null as string | null };
vi.mock('@/store/authStore', () => ({
  useAuthStore: vi.fn((selector?: (s: typeof authState) => unknown) =>
    typeof selector === 'function' ? selector(authState) : authState
  ),
}));

let keycloakConfigured = false;
vi.mock('@/core/auth/config', () => ({
  isKeycloakConfigured: () => keycloakConfigured,
}));

vi.mock('@/components/auth/AuthStatusSection', () => ({
  AuthStatusSection: () => null,
}));

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------
vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({ children }: { children: React.ReactNode; asChild?: boolean }) => <div>{children}</div>,
  ContextMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ContextMenuItem: ({ children, onSelect, disabled }: { children: React.ReactNode; onSelect?: () => void; disabled?: boolean }) =>
    <div data-testid="context-menu-item" aria-disabled={disabled || undefined} onClick={disabled ? undefined : onSelect}>{children}</div>,
}));

// ---------------------------------------------------------------------------
// Store state
// ---------------------------------------------------------------------------
const mockApplyUpdate = vi.fn();
const mockDismissUpdate = vi.fn();
const mockReloadProjectLocal = vi.fn();
const mockUninstallRemoteNodeDef = vi.fn();

let registryState: Record<string, unknown> = {
  builtinCount: 5,
  builtinKeys: new Set<string>(),
  projectLocalCount: 0,
  projectLocalKeys: new Set<string>(),
  remoteInstalledCount: 0,
  remoteInstalledKeys: new Set<string>(),
  overrides: [] as string[],
  loadErrors: [] as Array<{ file: string; message: string }>,
  registry: null,
  lockfile: null,
  availableUpdates: new Map<string, string>(),
  pinnedVersions: new Map<string, string>(),
  dismissUpdate: mockDismissUpdate,
};

vi.mock('@/store/registryStore', () => ({
  useRegistryStore: Object.assign(
    vi.fn((selector: (s: typeof registryState) => unknown) => selector(registryState)),
    {
      getState: () => ({
        reloadProjectLocal: mockReloadProjectLocal,
      }),
    },
  ),
}));

// The registry's page half (pinned versions, dismiss) reads the same fake state; its network
// actions are the mocks above.
vi.mock('@/shell/registryService', () => ({
  useRegistryStatusStore: vi.fn((selector: (s: typeof registryState) => unknown) => selector(registryState)),
  applyUpdate: (...args: unknown[]) => mockApplyUpdate(...args),
  uninstallRemoteNodeDef: (...args: unknown[]) => mockUninstallRemoteNodeDef(...args),
}));

const mockSetNotification = vi.fn();
let uiState: Record<string, unknown> = {
  notification: null as { message: string; type: 'success' | 'error' } | null,
  clearNotification: vi.fn(),
};

vi.mock('@/store/uiStore', () => ({
  useUiStore: Object.assign(
    vi.fn((selector: (s: typeof uiState) => unknown) => selector(uiState)),
    {
      getState: () => ({
        setNotification: mockSetNotification,
        openPublishNodeDefDialog: vi.fn(),
      }),
    },
  ),
}));

// Minimal FileSystem stand-in: InstalledTab only forwards `fs` to store
// actions (which are themselves mocked here), so the three methods it may
// touch are enough. Cast because we deliberately omit the rest of the interface.
let mockSource: unknown = null;
const mockFs = { exists: vi.fn(), readFile: vi.fn(), writeFile: vi.fn() } as unknown as FileSystem;
vi.mock('@/store/fileStore', () => ({
  useFileStore: vi.fn((selector) =>
    selector({
      fs: mockFs,
      projectPath: '/test/project',
      source: mockSource,
    }),
  ),
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeRemoteDef(namespace: string, name: string, version = '1.0.0') {
  return {
    kind: 'NodeDef' as const,
    apiVersion: 'v1' as const,
    metadata: {
      name,
      namespace,
      version,
      displayName: `${name} display`,
      description: 'desc',
      icon: 'Box',
      shape: 'rectangle' as const,
    },
    spec: { ports: [] },
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('InstalledTab — basic rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    keycloakConfigured = false;
    authState = { isAuthenticated: false, username: null };
    registryState = {
      builtinCount: 5,
      projectLocalCount: 0,
      projectLocalKeys: new Set<string>(),
      remoteInstalledCount: 0,
      remoteInstalledKeys: new Set<string>(),
      overrides: [],
      loadErrors: [],
      registry: null,
      lockfile: null,
      availableUpdates: new Map<string, string>(),
      pinnedVersions: new Map<string, string>(),
      dismissUpdate: mockDismissUpdate,
      builtinKeys: new Set<string>(),
    };
    uiState = { notification: null, clearNotification: vi.fn() };
  });

  it('renders built-in count summary badge', () => {
    renderInSession(<InstalledTab />, session);
    expect(screen.getByText('5 built-in')).toBeTruthy();
  });

  it('renders reload button', () => {
    renderInSession(<InstalledTab />, session);
    expect(screen.getByTestId('registry-reload-btn')).toBeTruthy();
  });

  it('shows notification banner when notification is set', () => {
    uiState.notification = { message: 'Success!', type: 'success' };
    renderInSession(<InstalledTab />, session);
    expect(screen.getByRole('status').textContent).toContain('Success!');
  });

  it('shows error notification with destructive styles', () => {
    uiState.notification = { message: 'Update failed: timeout', type: 'error' };
    renderInSession(<InstalledTab />, session);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Update failed: timeout');
  });

  it('shows load errors section when loadErrors is non-empty', () => {
    registryState.loadErrors = [{ file: 'bad.yaml', message: 'invalid format' }];
    renderInSession(<InstalledTab />, session);
    expect(screen.getByText('Validation Errors')).toBeTruthy();
    expect(screen.getByText('bad.yaml')).toBeTruthy();
  });
});

describe('InstalledTab — community-installed with update affordances', () => {
  const communityKey = 'acme/widget';

  beforeEach(() => {
    vi.clearAllMocks();
    keycloakConfigured = false;
    authState = { isAuthenticated: false, username: null };
    uiState = { notification: null, clearNotification: vi.fn() };

    registryState = {
      builtinCount: 2,
      projectLocalCount: 0,
      projectLocalKeys: new Set<string>(),
      remoteInstalledCount: 1,
      remoteInstalledKeys: new Set<string>([communityKey]),
      overrides: [],
      loadErrors: [],
      registry: {
        list: () => [makeRemoteDef('acme', 'widget', '1.0.0')],
      },
      lockfile: {
        lockfileVersion: 1,
        generatedAt: '2026-01-01T00:00:00.000Z',
        entries: {
          [communityKey]: { version: '1.0.0', source: 'remote' },
        },
      },
      availableUpdates: new Map<string, string>(),
      pinnedVersions: new Map<string, string>(),
      dismissUpdate: mockDismissUpdate,
      builtinKeys: new Set<string>(),
    };
  });

  it('lists opt-in official types separately from built-ins with an uninstall action', () => {
    registryState = {
      ...registryState,
      registry: { list: () => [makeRemoteDef('postgres', 'server')] },
      lockfile: { entries: { 'postgres/server': { source: 'remote-official', version: '1.0.0' } } },
      remoteInstalledCount: 0,
      remoteInstalledKeys: new Set<string>(),
    };
    renderInSession(<InstalledTab />, session);
    expect(screen.getByText('Registry Types (1)')).toBeTruthy();
    expect(screen.getByText('Official')).toBeTruthy();
    expect(screen.getByTestId('uninstall-btn-postgres/server')).toBeTruthy();
    expect(screen.getByText('Built-in Types (0)')).toBeTruthy();
  });

  it('shows community-installed section header', () => {
    renderInSession(<InstalledTab />, session);
    expect(screen.getByText('Community-Installed (1)')).toBeTruthy();
  });

  it('shows current version when no update available', () => {
    renderInSession(<InstalledTab />, session);
    expect(screen.getByText('v1.0.0')).toBeTruthy();
    expect(screen.queryByText(/→/)).toBeNull();
  });

  it('shows version upgrade arrow when update is available', () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    renderInSession(<InstalledTab />, session);
    // The upgrade label: v1.0.0 → v2.0.0
    const upgradeText = screen.getByText(/v1\.0\.0.*v2\.0\.0/);
    expect(upgradeText).toBeTruthy();
  });

  it('shows Update and Dismiss buttons when update is available', () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    renderInSession(<InstalledTab />, session);
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  });

  it('hides Update/Dismiss buttons when update is pinned (dismissed)', () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    registryState.pinnedVersions = new Map([[communityKey, '2.0.0']]);
    renderInSession(<InstalledTab />, session);
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('calls dismissUpdate with key and version when Dismiss is clicked', () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    renderInSession(<InstalledTab />, session);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(mockDismissUpdate).toHaveBeenCalledWith(communityKey, '2.0.0');
  });

  it('calls applyUpdate and shows success notification on Update click', async () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    mockApplyUpdate.mockResolvedValueOnce(undefined);
    renderInSession(<InstalledTab />, session);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    });
    expect(mockApplyUpdate).toHaveBeenCalledWith(expect.anything(), mockFs, 'acme', 'widget');
    // The session in context (compared by identity: a deep compare would build its stores).
    expect(mockApplyUpdate.mock.lastCall?.[0]).toBe(session);
    expect(mockSetNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'success' }),
    );
  });

  it('shows error notification when applyUpdate throws', async () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    mockApplyUpdate.mockRejectedValueOnce(new Error('network timeout'));
    renderInSession(<InstalledTab />, session);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    });
    expect(mockSetNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: expect.stringContaining('network timeout') }),
    );
  });

  it('disables Update button while update is in progress', async () => {
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    // Make applyUpdate hang so we can check intermediate state
    let resolveUpdate!: () => void;
    mockApplyUpdate.mockReturnValueOnce(new Promise<void>((res) => { resolveUpdate = res; }));
    renderInSession(<InstalledTab />, session);
    const updateBtn = screen.getByRole('button', { name: 'Update' });
    fireEvent.click(updateBtn);
    // Button should now show "Updating…" and be disabled
    expect(screen.getByRole('button', { name: 'Updating…' }).hasAttribute('disabled')).toBe(true);
    // Resolve to clean up
    await act(async () => { resolveUpdate(); });
  });

  it('calls applyUpdate with an open project and no projectPath (web)', async () => {
    // The web has no filesystem path: the open project is `fs` alone
    const { useFileStore } = await import('@/store/fileStore');
    vi.mocked(useFileStore).mockImplementation((selector) =>
      selector({ fs: mockFs, projectPath: null } as Parameters<typeof selector>[0]),
    );
    registryState.availableUpdates = new Map([[communityKey, '2.0.0']]);
    renderInSession(<InstalledTab />, session);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    });
    expect(mockApplyUpdate).toHaveBeenCalledWith(expect.anything(), mockFs, 'acme', 'widget');
    // Restore the default mock implementation
    vi.mocked(useFileStore).mockImplementation((selector) =>
      selector({ fs: mockFs, projectPath: '/test/project', source: mockSource } as Parameters<typeof selector>[0]),
    );
  });

  // -------------------------------------------------------------------------
  // Uninstall affordance
  // -------------------------------------------------------------------------

  it('shows Uninstall button on community-installed rows', () => {
    renderInSession(<InstalledTab />, session);
    expect(screen.getByTestId(`uninstall-btn-${communityKey}`)).toBeTruthy();
  });

  it('clicking Uninstall opens confirm dialog with the key', () => {
    renderInSession(<InstalledTab />, session);
    fireEvent.click(screen.getByTestId(`uninstall-btn-${communityKey}`));
    const dialog = screen.getByTestId('uninstall-confirm-dialog');
    expect(dialog.textContent).toContain(communityKey);
  });

  it('confirm in dialog calls uninstallRemoteNodeDef with namespace + name', async () => {
    mockUninstallRemoteNodeDef.mockResolvedValue(undefined);
    renderInSession(<InstalledTab />, session);
    fireEvent.click(screen.getByTestId(`uninstall-btn-${communityKey}`));
    await act(async () => {
      fireEvent.click(screen.getByTestId('uninstall-confirm-btn'));
    });
    expect(mockUninstallRemoteNodeDef).toHaveBeenCalledWith(
      expect.anything(), mockFs, 'acme', 'widget',
    );
    expect(mockUninstallRemoteNodeDef.mock.lastCall?.[0]).toBe(session);
  });

  it('shows success notification after successful uninstall', async () => {
    mockUninstallRemoteNodeDef.mockResolvedValue(undefined);
    renderInSession(<InstalledTab />, session);
    fireEvent.click(screen.getByTestId(`uninstall-btn-${communityKey}`));
    await act(async () => {
      fireEvent.click(screen.getByTestId('uninstall-confirm-btn'));
    });
    expect(mockSetNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'success' }),
    );
  });

  it('confirm dialog mentions built-in restoration when key collides with a built-in', () => {
    registryState.builtinKeys = new Set([communityKey]);
    renderInSession(<InstalledTab />, session);
    fireEvent.click(screen.getByTestId(`uninstall-btn-${communityKey}`));
    expect(screen.getByTestId('uninstall-confirm-dialog').textContent).toMatch(/built-in/i);
  });
});

describe('InstalledTab — offline and view only', () => {
  const key = 'acme/widget';
  const publish = () => screen.getByText(/Publish to Registry/).closest('[data-testid="context-menu-item"]')!;

  beforeEach(() => {
    vi.clearAllMocks();
    keycloakConfigured = true;
    authState = { isAuthenticated: true, username: 'acme' };
    uiState = { notification: null, clearNotification: vi.fn() };
    mockSource = null;
    useConnectivityStore.setState({ online: true });
    registryState = {
      builtinCount: 2,
      projectLocalCount: 1,
      projectLocalKeys: new Set<string>(['mine/local']),
      remoteInstalledCount: 1,
      remoteInstalledKeys: new Set<string>([key]),
      overrides: [],
      loadErrors: [],
      registry: { list: () => [makeRemoteDef('acme', 'widget', '1.0.0'), makeRemoteDef('mine', 'local')] },
      lockfile: { lockfileVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', entries: { [key]: { version: '1.0.0', source: 'remote' } } },
      availableUpdates: new Map<string, string>([[key, '1.1.0']]),
      pinnedVersions: new Map<string, string>(),
      dismissUpdate: mockDismissUpdate,
      builtinKeys: new Set<string>(),
    };
  });
  afterEach(() => {
    mockSource = null;
    useConnectivityStore.setState({ online: true });
  });

  it('online and writable: Update, Uninstall and Publish are enabled and carry no reason', () => {
    renderInSession(<InstalledTab />, session);
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId(`uninstall-btn-${key}`) as HTMLButtonElement).disabled).toBe(false);
    expect(publish().getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByText(NEEDS_CONNECTION)).toBeNull();
  });

  it('offline: Update and Publish are disabled with "Needs a connection" and do nothing; Uninstall, which needs no connection, stays', () => {
    useConnectivityStore.setState({ online: false });
    renderInSession(<InstalledTab />, session);
    const update = screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement;
    expect(update.disabled).toBe(true);
    expect(update.title).toBe(NEEDS_CONNECTION);
    fireEvent.click(update);
    expect(mockApplyUpdate).not.toHaveBeenCalled();
    expect(publish().getAttribute('aria-disabled')).toBe('true');
    expect(publish().textContent).toContain(NEEDS_CONNECTION);
    expect((screen.getByTestId(`uninstall-btn-${key}`) as HTMLButtonElement).disabled).toBe(false);
  });

  it('back online: they are enabled again without a reload', () => {
    useConnectivityStore.setState({ online: false });
    renderInSession(<InstalledTab />, session);
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(true);
    act(() => useConnectivityStore.setState({ online: true }));
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(false);
    expect(publish().getAttribute('aria-disabled')).toBeNull();
  });

  it('view-only: Update, Uninstall and Publish are disabled with "This project is view only."', () => {
    mockSource = { capabilities: { write: false } };
    renderInSession(<InstalledTab />, session);
    const update = screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement;
    expect(update.disabled).toBe(true);
    expect(update.title).toBe(VIEW_ONLY_TEXT);
    const uninstall = screen.getByTestId(`uninstall-btn-${key}`) as HTMLButtonElement;
    expect(uninstall.disabled).toBe(true);
    expect(uninstall.title).toBe(VIEW_ONLY_TEXT);
    expect(publish().textContent).toContain(VIEW_ONLY_TEXT);
    expect(publish().getAttribute('aria-disabled')).toBe('true');
  });

  it('view-only and offline: view only wins, since coming back online does not help', () => {
    mockSource = { capabilities: { write: false } };
    useConnectivityStore.setState({ online: false });
    renderInSession(<InstalledTab />, session);
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).title).toBe(VIEW_ONLY_TEXT);
    expect(publish().textContent).toContain(VIEW_ONLY_TEXT);
    expect(publish().textContent).not.toContain(NEEDS_CONNECTION);
  });
});
