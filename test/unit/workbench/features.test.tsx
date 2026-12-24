import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, cleanup, fireEvent, renderHook, act, within } from '@testing-library/react';
import { TopMenubar } from '@/components/layout/TopMenubar';
import { LeftToolbar } from '@/components/layout/LeftToolbar';
import { StatusBar } from '@/components/layout/StatusBar';
import { RightPanel } from '@/components/layout/RightPanel';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useUiStore } from '@/store/uiStore';
import { computeEffectiveUpdateCount } from '@/store/registryStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { NO_FEATURES, useFeatures, type WorkbenchFeatures } from '@/workbench/features';
import { Workbench } from '@/workbench/Workbench';
import { useAuthStore } from '@/store/authStore';
import { useThemeStore } from '@/store/themeStore';
import { websiteFeatures } from '@/website/features';
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

vi.mock('@/components/canvas/Canvas', () => ({ Canvas: () => null }));
vi.mock('@/core/auth/config', () => ({ isKeycloakConfigured: () => true }));

let session: Session;
const initialTheme = useThemeStore.getState();
beforeEach(() => {
  session = createTestSession();
  session.file.setState({ source: memorySource(new InMemoryFileSystem('p')) });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.HTMLElement.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  useThemeStore.setState(initialTheme, true);
  session.file.setState({ source: null });
});

function openFileMenu(features?: WorkbenchFeatures) {
  renderInSession(<TopMenubar />, session, { features });
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'File' }), { key: 'Enter' });
}

/** The open File menu's entries in order: item names and "—" for each separator. */
function fileMenuEntries(): string[] {
  const menu = screen.getByRole('menu');
  return [...menu.children].map((el) => (el.getAttribute('role') === 'separator' ? '—' : (el.textContent ?? '')));
}

function paletteTitles(): string[] {
  return screen.getAllByRole('option').map((o) => o.textContent ?? '');
}
const has = (options: string[], title: string) => options.some((o) => o.startsWith(title));

describe('useFeatures', () => {
  it('(a) is NO_FEATURES with no provider', () => {
    const { result } = renderHook(() => useFeatures());
    expect(result.current).toBe(NO_FEATURES);
    expect(result.current).toEqual({});
  });
});

describe('TopMenubar and the features', () => {
  it('(b) with no features, File holds Export… only, with no separator', () => {
    openFileMenu({});
    expect(fileMenuEntries()).toEqual(['Export… ⇧⌘E']);
    expect(screen.queryByRole('menuitem', { name: /^Open…/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Open Recent' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /^Save/ })).toBeNull();
  });

  it('File ▸ Save calls the save feature with the session from context', () => {
    const save = vi.fn();
    openFileMenu({ ...websiteFeatures, save });
    fireEvent.click(screen.getByRole('menuitem', { name: /^Save/ }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toBe(session);
  });

  it("(c) with the website's features and a writable project, File is Open…, Open Recent, Save, Export… as today", () => {
    openFileMenu();
    expect(fileMenuEntries()).toEqual(['Open… ⌘O', 'Open Recent', '—', 'Save ⌘S', '—', 'Export… ⇧⌘E']);
  });
});

describe('the palette and the features', () => {
  it('(d) with no features, it lacks Open…, Save and New from Template…', () => {
    renderInSession(<CommandPalette open onClose={() => {}} />, session, { features: {} });
    const options = paletteTitles();
    for (const t of ['Open…', 'Save', 'New from Template…']) expect(has(options, t), t).toBe(false);
    expect(has(options, 'Export…')).toBe(true);
  });

  it("(d) with the website's features, it has all three", () => {
    renderInSession(<CommandPalette open onClose={() => {}} />, session);
    const options = paletteTitles();
    for (const t of ['Open…', 'Save', 'New from Template…']) expect(has(options, t), t).toBe(true);
  });
});

describe('the registry and the features', () => {
  const REGISTRY_UPDATES = new Map([['a/x', '2.0.0'], ['a/y', '2.0.0'], ['a/z', '2.0.0']]);

  beforeEach(() => {
    useUiStore.setState({ rightPanelCollapsed: false, rightPanelMode: 'registry' } as never);
    session.types.setState({ availableUpdates: REGISTRY_UPDATES } as never);
    useRegistryStatusStore.setState({ pinnedVersions: new Map([['a/z', '2.0.0']]), remoteStatus: 'unknown' });
  });
  afterEach(() => {
    useUiStore.setState({ rightPanelMode: 'properties' } as never);
    session.types.setState({ availableUpdates: new Map() } as never);
    useRegistryStatusStore.setState({ pinnedVersions: new Map(), remoteStatus: 'unknown' });
  });

  it('(e) with no features, there is no Registry menu, toolbar tool, status indicator or registry panel', () => {
    renderInSession(
      <TooltipProvider>
        <TopMenubar />
        <LeftToolbar />
        <StatusBar />
        <RightPanel />
      </TooltipProvider>,
      session,
      { features: {} },
    );
    expect(screen.queryByRole('menuitem', { name: 'Registry' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Open Registry/ })).toBeNull();
    expect(screen.queryByTestId('registry-indicator')).toBeNull();
    expect(screen.queryByTestId('tab-installed')).toBeNull();
    // In 'registry' mode with no registry, the details view shows
    expect(screen.getByText('Select a node to view its properties.')).toBeTruthy();
  });

  it("(f) with the website's features, all four are there, the badge counts the undismissed updates, and the dot follows remoteStatus", () => {
    renderInSession(
      <TooltipProvider>
        <TopMenubar />
        <LeftToolbar />
        <StatusBar />
        <RightPanel />
      </TooltipProvider>,
      session,
    );
    expect(screen.getByRole('menuitem', { name: 'Registry' })).toBeTruthy();
    const tool = screen.getByRole('button', { name: /^Open Registry/ });
    expect(tool.textContent).toBe(String(computeEffectiveUpdateCount(REGISTRY_UPDATES, new Map([['a/z', '2.0.0']]))));
    expect(tool.textContent).toBe('2');
    expect(screen.getByTestId('registry-indicator')).toBeTruthy();
    expect(screen.getByTestId('tab-installed')).toBeTruthy();

    expect(screen.getByTestId('registry-status-dot').className).toContain('bg-muted-foreground');
    act(() => useRegistryStatusStore.setState({ remoteStatus: 'online' }));
    expect(screen.getByTestId('registry-status-dot').className).toContain('bg-success-foreground');
    act(() => useRegistryStatusStore.setState({ remoteStatus: 'offline' }));
    expect(screen.getByTestId('registry-status-dot').className).toContain('bg-destructive');
  });
});

describe('sign-in, the theme toggle, Appearance and the banners, and the features', () => {
  beforeEach(() => {
    useAuthStore.setState({ isAuthenticated: true, username: 'ada' } as never);
    useUiStore.setState({ showAppearanceDialog: true, appUpdated: true } as never);
    session.file.setState({ error: 'Could not save.', status: 'ready' } as never);
    session.file.setState({ extendsBase: 'base' } as never);
    session.base.setState({ status: 'failed', message: 'It is gone.', baseName: 'base', downloading: false } as never);
  });
  afterEach(() => {
    useAuthStore.setState({ isAuthenticated: false, username: null } as never);
    useUiStore.setState({ showAppearanceDialog: false, appUpdated: false } as never);
    session.file.setState({ error: null, extendsBase: undefined } as never);
    session.base.setState({ status: 'idle', message: undefined } as never);
  });

  const BANNER = /Part of ArchCanvas couldn't load/;

  it('(g) with no features, there is no sign-in, theme toggle, palette, mode, text size or app-update and file-error banner', () => {
    useThemeStore.setState({ uiScale: 1.234, statusBarDensity: 'expanded' } as never);
    renderInSession(<Workbench />, session, { features: {} });
    expect(screen.queryByText('@ada')).toBeNull();
    // The open dialog hides the rest of the page from the accessibility tree, hence `hidden`.
    expect(screen.queryByRole('button', { name: /^(Light mode|Dark mode|System \(auto\))$/, hidden: true })).toBeNull();
    // Appearance keeps its layout section
    expect(screen.getByText('Layout Profile')).toBeTruthy();
    expect(screen.getByText('Status Bar Density')).toBeTruthy();
    expect(screen.getByText('Sidebar Width')).toBeTruthy();
    expect(screen.queryByText('Color Palette')).toBeNull();
    expect(screen.queryByText('Mode')).toBeNull();
    expect(screen.queryByTestId('ui-scale-slider')).toBeNull();
    expect(screen.queryByText(BANNER)).toBeNull();
    expect(screen.queryByText('Could not save.')).toBeNull();
    // the workbench's own banners stay
    expect(screen.getByText(/Showing only this project's files/)).toBeTruthy();
    // No layout profile matches, and there is no palette: focus lands on the pressed density, not the first card
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expanded', hidden: true }));
  });

  it("(h) with the website's features, they are all there, the toggle last in the toolbar, the banners before the base banner", () => {
    renderInSession(<Workbench />, session);
    expect(screen.getByText('@ada')).toBeTruthy();
    const toolbarButtons = within(screen.getByTestId('left-toolbar')).getAllByRole('button', { hidden: true });
    expect(toolbarButtons[toolbarButtons.length - 1].getAttribute('aria-label')).toMatch(/^(Light mode|Dark mode|System \(auto\))$/);
    for (const t of ['Layout Profile', 'Color Palette', 'Mode', 'UI Scale', 'Status Bar Density', 'Sidebar Width']) {
      expect(screen.getByText(t), t).toBeTruthy();
    }
    // the sections keep their order
    const order = ['Layout Profile', 'Color Palette', 'Mode', 'UI Scale', 'Status Bar Density', 'Sidebar Width'].map((t) => screen.getByText(t));
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING, order[i].textContent!).toBeTruthy();
    }
    const update = screen.getByText(BANNER);
    const error = screen.getByText('Could not save.');
    const base = screen.getByText(/Showing only this project's files/);
    expect(update.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(error.compareDocumentPosition(base) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
