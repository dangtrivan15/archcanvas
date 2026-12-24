import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Stub matchMedia for jsdom
const matchMediaMock = vi.fn().mockReturnValue({
  matches: false,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
} as unknown as MediaQueryList);
vi.stubGlobal('matchMedia', matchMediaMock);

// Mock uiStore for cross-store calls in applyLayoutProfile
const mockSetSidebarWidthPreset = vi.fn();
vi.mock('@/store/uiStore', () => ({
  useUiStore: {
    getState: () => ({ setSidebarWidthPreset: mockSetSidebarWidthPreset }),
  },
}));

let useThemeStore: typeof import('@/store/themeStore').useThemeStore;
let saves: Array<{ next: Record<string, unknown>; change: Record<string, unknown> }>;

describe('themeStore', () => {
  beforeEach(async () => {
    vi.resetModules();
    const mod = await import('@/store/themeStore');
    useThemeStore = mod.useThemeStore;
    const port = await import('@/settings/port');
    saves = [];
    port.setSettingsPort(
      { read: () => ({}), write: (next, change) => { saves.push({ next, change }); } },
      port.DEFAULT_SETTINGS,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('matchMedia', matchMediaMock);
  });

  it('importing it touches nothing: <html> and localStorage stay untouched', async () => {
    vi.resetModules();
    const html = document.documentElement;
    html.removeAttribute('style');
    html.removeAttribute('data-mode');
    const calls: string[] = [];
    for (const method of ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        calls.push(method);
        return null;
      });
    }
    await import('@/store/themeStore');
    expect(html.hasAttribute('style')).toBe(false);
    expect(html.hasAttribute('data-mode')).toBe(false);
    expect(calls).toEqual([]);
  });

  it('has correct defaults', () => {
    const state = useThemeStore.getState();
    expect(state.palette).toBe('rose-pine');
    expect(state.mode).toBe('light');
    expect(state.uiScale).toBe(100);
    expect(state.statusBarDensity).toBe('comfortable');
    expect(state.toolbarButtonSize).toBe(36);
    expect(state.nodeTextScale).toBe(1);
  });

  it('setPalette updates state', () => {
    useThemeStore.getState().setPalette('catppuccin');
    expect(useThemeStore.getState().palette).toBe('catppuccin');
  });

  it('setMode updates state', () => {
    useThemeStore.getState().setMode('dark');
    expect(useThemeStore.getState().mode).toBe('dark');
  });

  it('setUiScale updates state', () => {
    useThemeStore.getState().setUiScale(120);
    expect(useThemeStore.getState().uiScale).toBe(120);
  });

  it('setUiScale clamps below minimum to 80', () => {
    useThemeStore.getState().setUiScale(50);
    expect(useThemeStore.getState().uiScale).toBe(80);
  });

  it('setUiScale clamps above maximum to 150', () => {
    useThemeStore.getState().setUiScale(200);
    expect(useThemeStore.getState().uiScale).toBe(150);
  });

  it('setStatusBarDensity updates state', () => {
    useThemeStore.getState().setStatusBarDensity('compact');
    expect(useThemeStore.getState().statusBarDensity).toBe('compact');
  });

  it('getResolvedMode returns mode directly for light/dark', () => {
    useThemeStore.getState().setMode('dark');
    expect(useThemeStore.getState().getResolvedMode()).toBe('dark');
  });

  it('getResolvedMode resolves system mode', () => {
    matchMediaMock.mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    useThemeStore.getState().setMode('system');
    expect(useThemeStore.getState().getResolvedMode()).toBe('dark');
  });

  // --- Layout Profile tests ---

  it('applyLayoutProfile sets all five values for compact', () => {
    mockSetSidebarWidthPreset.mockClear();
    useThemeStore.getState().applyLayoutProfile('compact');
    const state = useThemeStore.getState();
    expect(state.uiScale).toBe(85);
    expect(state.statusBarDensity).toBe('compact');
    expect(state.toolbarButtonSize).toBe(36);
    expect(state.nodeTextScale).toBe(0.833);
    expect(mockSetSidebarWidthPreset).toHaveBeenCalledWith('narrow');
  });

  it('applyLayoutProfile sets all five values for spacious', () => {
    mockSetSidebarWidthPreset.mockClear();
    useThemeStore.getState().applyLayoutProfile('spacious');
    const state = useThemeStore.getState();
    expect(state.uiScale).toBe(120);
    expect(state.statusBarDensity).toBe('expanded');
    expect(state.toolbarButtonSize).toBe(44);
    expect(state.nodeTextScale).toBe(1.167);
    expect(mockSetSidebarWidthPreset).toHaveBeenCalledWith('wide');
  });

  it('setUiScale does NOT reset toolbarButtonSize or nodeTextScale', () => {
    useThemeStore.getState().applyLayoutProfile('spacious');
    expect(useThemeStore.getState().toolbarButtonSize).toBe(44);
    useThemeStore.getState().setUiScale(110);
    expect(useThemeStore.getState().toolbarButtonSize).toBe(44);
    expect(useThemeStore.getState().nodeTextScale).toBe(1.167);
  });

  it('setStatusBarDensity does NOT reset toolbarButtonSize or nodeTextScale', () => {
    useThemeStore.getState().applyLayoutProfile('spacious');
    useThemeStore.getState().setStatusBarDensity('compact');
    expect(useThemeStore.getState().toolbarButtonSize).toBe(44);
    expect(useThemeStore.getState().nodeTextScale).toBe(1.167);
  });

  // --- Saves through the settings port ---

  it('setStatusBarDensity saves the density, and only that', () => {
    useThemeStore.getState().setStatusBarDensity('compact');
    expect(saves).toHaveLength(1);
    expect(saves[0].change).toEqual({ statusBarDensity: 'compact' });
    expect(saves[0].next).toMatchObject({ statusBarDensity: 'compact', toolbarButtonSize: 36, nodeTextScale: 1 });
  });

  it('setStatusBarDensity saves even when the density is the one already there', () => {
    useThemeStore.getState().setStatusBarDensity('comfortable');
    expect(saves).toHaveLength(1);
    expect(saves[0].change).toEqual({ statusBarDensity: 'comfortable' });
  });

  it('applyLayoutProfile saves density, toolbar size and node text scale in one save', () => {
    useThemeStore.getState().applyLayoutProfile('spacious');
    expect(saves).toHaveLength(1);
    expect(saves[0].change).toEqual({ statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167 });
  });

  it('palette, mode and uiScale setters do not save layout settings', () => {
    useThemeStore.getState().setPalette('catppuccin');
    useThemeStore.getState().setMode('dark');
    useThemeStore.getState().setUiScale(120);
    expect(saves).toEqual([]);
  });
});
