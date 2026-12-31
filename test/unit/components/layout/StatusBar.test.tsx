import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { StatusBar } from '@/components/layout/StatusBar';
import { goToCanvas } from '@/lib/canvasChange';
import { useRegistryStore } from '@/store/registryStore';
import { useThemeStore } from '@/store/themeStore';
import { version } from '../../../../package.json';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

// A link to another canvas goes through the shared canvas change, tested on its own (canvasChange.test).
vi.mock('@/lib/canvasChange', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/canvasChange')>()),
  goToCanvas: vi.fn(),
}));

// The canvases with a disk conflict or that can't be read: none, unless a test says otherwise.
const diskSync = vi.hoisted(() => ({ state: { conflicts: new Map(), readOnly: new Map() } }));
vi.mock('@/store/diskSyncStore', () => ({
  useDiskSyncStore: (selector: (s: typeof diskSync.state) => unknown) => selector(diskSync.state),
}));

// Mock motion/react — required for happy-dom test environment
vi.mock('motion/react', () => ({
  motion: {
    span: ({ children, ...props }: Record<string, unknown>) => <span {...props}>{children as React.ReactNode}</span>,
    button: ({ children, ...props }: Record<string, unknown>) => <button {...props}>{children as React.ReactNode}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useReducedMotion: () => false,
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: vi.fn((selector) =>
    selector({
      statusBarDensity: 'comfortable',
    }),
  ),
}));

// Mock registryStore and uiStore (used by registry indicator)
vi.mock('@/store/registryStore', () => ({
  useRegistryStore: vi.fn((selector) =>
    selector({
      builtinCount: 32,
      projectLocalCount: 0,
      overrides: [],
      loadErrors: [],
      availableUpdates: new Map(),
      pinnedVersions: new Map(),
      remoteStatus: 'unknown',
      communityTotalCount: 0,
    }),
  ),
  computeEffectiveUpdateCount: (
    availableUpdates: Map<string, string>,
    pinnedVersions: Map<string, string>,
  ) =>
    [...availableUpdates.entries()].filter(([k, v]) => pinnedVersions.get(k) !== v).length,
}));

// The registry's page half (pinned versions, remote status, community count) reads the same fake
// state as the registry store above, so each test sets both halves in one place.
vi.mock('@/shell/registryService', async () => {
  const { useRegistryStore: registryHook } = await import('@/store/registryStore');
  return {
    useRegistryStatusStore: (selector: (s: unknown) => unknown) =>
      (registryHook as unknown as (sel: (s: unknown) => unknown) => unknown)(selector),
  };
});

const mockOpenRegistryPanel = vi.fn();
const mockOpenValidationPanel = vi.fn();

vi.mock('@/store/uiStore', () => ({
  useUiStore: vi.fn((selector) =>
    selector({
      openRegistryPanel: mockOpenRegistryPanel,
      openValidationPanel: mockOpenValidationPanel,
    }),
  ),
}));

// Mock stores that StatusBar depends on
vi.mock('@/store/fileStore', () => {
  const state = {
    dirtyCanvases: new Set(),
    getCanvas: () => ({ data: { nodes: [], edges: [] } }),
    project: { root: { filePath: 'test.yml' }, canvases: new Map(), byFile: new Map(), errors: [] },
  };
  return { useFileStore: Object.assign(vi.fn((selector) => selector(state)), { getState: () => state }) };
});

vi.mock('@/store/navigationStore', () => ({
  useNavigationStore: vi.fn((selector) =>
    selector({
      currentCanvasId: 'root',
      breadcrumb: [{ displayName: 'Root' }],
    }),
  ),
}));

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

describe('StatusBar selection count', () => {
  beforeEach(() => {
    session.canvas.setState({
      selectedNodeIds: new Set(),
      selectedEdgeKeys: new Set(),
    });
  });

  it('does not show selection count when nothing is selected', () => {
    renderInSession(<StatusBar />, session);
    expect(screen.queryByTestId('selection-count')).toBeNull();
  });

  it('shows selection count when nodes are selected', () => {
    session.canvas.setState({ selectedNodeIds: new Set(['a', 'b']), selectedEdgeKeys: new Set() });
    renderInSession(<StatusBar />, session);
    const pill = screen.getByTestId('selection-count');
    expect(pill.textContent).toContain('2 selected');
  });

  it('shows selection count when edges are selected', () => {
    session.canvas.setState({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set(['a→b']) });
    renderInSession(<StatusBar />, session);
    const pill = screen.getByTestId('selection-count');
    expect(pill.textContent).toContain('1 selected');
  });

  it('shows combined count for nodes and edges', () => {
    session.canvas.setState({ selectedNodeIds: new Set(['a']), selectedEdgeKeys: new Set(['b→c']) });
    renderInSession(<StatusBar />, session);
    const pill = screen.getByTestId('selection-count');
    expect(pill.textContent).toContain('2 selected');
  });
});

describe('StatusBar pin update error', () => {
  beforeEach(() => session.pinAction.getState().dismiss());

  it('shows nothing until a pin action fails', () => {
    renderInSession(<StatusBar />, session);
    expect(screen.queryByTestId('pin-update-error')).toBeNull();
  });

  it('shows a short label with the full message in its title, and a click clears it', () => {
    session.pinAction.getState().setError('GitHub rate limit reached; try again after 14:05');
    renderInSession(<StatusBar />, session);
    const item = screen.getByTestId('pin-update-error');
    expect(item.textContent).toBe('Update failed');
    expect(item.getAttribute('title')).toBe('GitHub rate limit reached; try again after 14:05');
    fireEvent.click(item);
    expect(screen.queryByTestId('pin-update-error')).toBeNull();
    expect(session.pinAction.getState().error).toBeNull();
  });
});

describe('StatusBar density', () => {
  const mockedUseThemeStore = vi.mocked(useThemeStore);

  beforeEach(() => {
    session.canvas.setState({
      selectedNodeIds: new Set(),
      selectedEdgeKeys: new Set(),
    });
    mockedUseThemeStore.mockImplementation((selector) =>
      selector({
        statusBarDensity: 'comfortable',
      } as ReturnType<typeof useThemeStore.getState>),
    );
  });

  it('renders with data-testid status-bar', () => {
    renderInSession(<StatusBar />, session);
    expect(screen.getByTestId('status-bar')).toBeTruthy();
  });

  it('applies compact density classes', () => {
    mockedUseThemeStore.mockImplementation((selector) =>
      selector({
        statusBarDensity: 'compact',
      } as ReturnType<typeof useThemeStore.getState>),
    );
    renderInSession(<StatusBar />, session);
    const bar = screen.getByTestId('status-bar');
    expect(bar.className).toContain('h-5');
    expect(bar.className).toContain('text-[10px]');
    expect(bar.className).toContain('px-2');
  });

  it('applies comfortable density classes (default)', () => {
    renderInSession(<StatusBar />, session);
    const bar = screen.getByTestId('status-bar');
    expect(bar.className).toContain('h-6');
    expect(bar.className).toContain('text-xs');
    expect(bar.className).toContain('px-3');
  });

  it('applies expanded density classes', () => {
    mockedUseThemeStore.mockImplementation((selector) =>
      selector({
        statusBarDensity: 'expanded',
      } as ReturnType<typeof useThemeStore.getState>),
    );
    renderInSession(<StatusBar />, session);
    const bar = screen.getByTestId('status-bar');
    expect(bar.className).toContain('h-8');
    expect(bar.className).toContain('text-[13px]');
    expect(bar.className).toContain('px-3.5');
  });
});

describe('StatusBar registry indicator', () => {
  const mockedUseRegistryStore = vi.mocked(useRegistryStore);

  beforeEach(() => {
    session.canvas.setState({
      selectedNodeIds: new Set(),
      selectedEdgeKeys: new Set(),
    });
    mockOpenRegistryPanel.mockClear();
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
  });

  it('shows builtin count', () => {
    renderInSession(<StatusBar />, session);
    const indicator = screen.getByTestId('registry-indicator');
    expect(indicator.textContent).toContain('32');
    expect(indicator.textContent).toContain('types');
  });

  it('shows "N + M types" when projectLocalCount > 0', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 3,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const indicator = screen.getByTestId('registry-indicator');
    expect(indicator.textContent).toContain('32');
    expect(indicator.textContent).toContain('3');
  });

  it('clicking indicator calls openRegistryPanel', () => {
    renderInSession(<StatusBar />, session);
    fireEvent.click(screen.getByTestId('registry-indicator'));
    expect(mockOpenRegistryPanel).toHaveBeenCalled();
  });
});

describe('StatusBar nodedef updates badge', () => {
  const mockedUseRegistryStore = vi.mocked(useRegistryStore);

  beforeEach(() => {
    session.canvas.setState({
      selectedNodeIds: new Set(),
      selectedEdgeKeys: new Set(),
    });
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
  });

  it('hides badge when no updates are available', () => {
    renderInSession(<StatusBar />, session);
    expect(screen.queryByTestId('nodedef-updates-badge')).toBeNull();
  });

  it('shows badge with count when updates are available', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map([['acme/widget', '2.0.0']]),
        pinnedVersions: new Map(),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const badge = screen.getByTestId('nodedef-updates-badge');
    expect(badge.textContent).toContain('Updates (1)');
  });

  it('hides badge when all updates are pinned (dismissed)', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map([['acme/widget', '2.0.0']]),
        pinnedVersions: new Map([['acme/widget', '2.0.0']]),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    expect(screen.queryByTestId('nodedef-updates-badge')).toBeNull();
  });

  it('shows badge count excluding pinned entries', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map([
          ['acme/widget', '2.0.0'],
          ['acme/gadget', '3.0.0'],
        ]),
        pinnedVersions: new Map([['acme/widget', '2.0.0']]),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const badge = screen.getByTestId('nodedef-updates-badge');
    expect(badge.textContent).toContain('Updates (1)');
  });

  it('re-shows badge when newer version supersedes pin', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map([['acme/widget', '3.0.0']]),
        pinnedVersions: new Map([['acme/widget', '2.0.0']]),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const badge = screen.getByTestId('nodedef-updates-badge');
    expect(badge.textContent).toContain('Updates (1)');
  });
});

describe('StatusBar validation indicator', () => {
  beforeEach(() => {
    session.canvas.setState({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
    session.validation.setState({ report: null, status: 'idle' });
    mockOpenValidationPanel.mockClear();
  });

  function setSummary(summary: { error?: number; critical: number; warning: number; info: number; total: number }) {
    session.validation.setState({
      report: { canvasId: '__root__', findings: [], summary: { error: 0, ...summary }, ranAt: 0 },
      status: 'done',
    });
  }

  it('hides the badge when there is no report', () => {
    renderInSession(<StatusBar />, session);
    expect(screen.queryByTestId('validation-indicator')).toBeNull();
  });

  it('hides the badge when critical + warning counts are zero', () => {
    setSummary({ critical: 0, warning: 0, info: 3, total: 3 });
    renderInSession(<StatusBar />, session);
    expect(screen.queryByTestId('validation-indicator')).toBeNull();
  });

  it('shows the badge with combined critical+warning count, tinted as a warning when no critical findings', () => {
    setSummary({ critical: 0, warning: 2, info: 0, total: 2 });
    renderInSession(<StatusBar />, session);
    const indicator = screen.getByTestId('validation-indicator');
    expect(indicator.textContent).toContain('2');
    expect(indicator.className).toContain('text-warning-foreground');
  });

  it('tints the badge as destructive when there is at least one critical finding', () => {
    setSummary({ critical: 1, warning: 1, info: 0, total: 2 });
    renderInSession(<StatusBar />, session);
    const indicator = screen.getByTestId('validation-indicator');
    expect(indicator.textContent).toContain('2');
    expect(indicator.className).toContain('text-destructive');
  });

  it('calls openValidationPanel when clicked', () => {
    setSummary({ critical: 1, warning: 0, info: 0, total: 1 });
    renderInSession(<StatusBar />, session);
    fireEvent.click(screen.getByTestId('validation-indicator'));
    expect(mockOpenValidationPanel).toHaveBeenCalled();
  });
});

describe('StatusBar registry remote status dot', () => {
  const mockedUseRegistryStore = vi.mocked(useRegistryStore);

  beforeEach(() => {
    session.canvas.setState({ selectedNodeIds: new Set(), selectedEdgeKeys: new Set() });
  });

  it('shows green dot when remoteStatus is online', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'online',
        communityTotalCount: 42,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const dot = screen.getByTestId('registry-status-dot');
    expect(dot.className).toContain('bg-success-foreground');
  });

  it('shows red dot when remoteStatus is offline', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'offline',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const dot = screen.getByTestId('registry-status-dot');
    expect(dot.className).toContain('bg-destructive');
  });

  it('shows yellow dot when remoteStatus is checking', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'checking',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const dot = screen.getByTestId('registry-status-dot');
    expect(dot.className).toContain('bg-warning-foreground');
  });

  it('shows gray dot when remoteStatus is unknown', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'unknown',
        communityTotalCount: 0,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const dot = screen.getByTestId('registry-status-dot');
    expect(dot.className).toContain('bg-muted-foreground');
  });

  it('shows community count when online', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'online',
        communityTotalCount: 99,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const indicator = screen.getByTestId('registry-indicator');
    expect(indicator.textContent).toContain('99 community');
  });

  it('does not show community count when offline', () => {
    mockedUseRegistryStore.mockImplementation((selector) =>
      selector({
        builtinCount: 32,
        projectLocalCount: 0,
        overrides: [],
        loadErrors: [],
        availableUpdates: new Map(),
        pinnedVersions: new Map(),
        remoteStatus: 'offline',
        communityTotalCount: 99,
      } as any),
    );
    renderInSession(<StatusBar />, session);
    const indicator = screen.getByTestId('registry-indicator');
    expect(indicator.textContent).not.toContain('community');
  });
});

describe('StatusBar version', () => {
  it('shows the version from package.json', () => {
    renderInSession(<StatusBar />, session);
    expect(screen.getByText(`ArchCanvas v${version}`)).toBeTruthy();
  });
});

describe('StatusBar links to another canvas', () => {
  it("'changed on disk' moves through the shared canvas change: in turn with one in flight, saving the view it leaves", () => {
    diskSync.state = { conflicts: new Map(), readOnly: new Map([['sub', { message: 'Unreadable.' }]]) };
    renderInSession(<StatusBar />, session);

    fireEvent.click(screen.getByTestId('disk-changes-indicator'));
    // By identity: a deep compare would read every store of the session.
    const [given, canvasId] = vi.mocked(goToCanvas).mock.calls.at(-1)!;
    expect(given).toBe(session);
    expect(canvasId).toBe('sub');
    diskSync.state = { conflicts: new Map(), readOnly: new Map() };
  });
});
