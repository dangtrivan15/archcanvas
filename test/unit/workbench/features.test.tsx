import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { screen, cleanup, fireEvent, renderHook, act } from '@testing-library/react';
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
import { createTestSession, renderInSession } from '../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.file.setState({ source: memorySource(new InMemoryFileSystem('p')) });
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.HTMLElement.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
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
