import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { findPalette } from '@/core/theme/palettes';
import { camelToKebab } from '@/core/theme/applyTheme';

const STORAGE_KEY = 'archcanvas:theme';

type Listener = () => void;
let mqlListeners: Listener[];
let mqlMatches: boolean;
const matchMediaMock = vi.fn();

function stubMatchMedia() {
  mqlListeners = [];
  mqlMatches = false;
  matchMediaMock.mockImplementation(() => ({
    get matches() { return mqlMatches; },
    addEventListener: (_: string, l: Listener) => { mqlListeners.push(l); },
    removeEventListener: (_: string, l: Listener) => { mqlListeners = mqlListeners.filter((x) => x !== l); },
  }));
  vi.stubGlobal('matchMedia', matchMediaMock);
}

// applyLayoutProfile makes a cross-store call; the real uiStore is not under test here.
vi.mock('@/store/uiStore', () => ({
  useUiStore: { getState: () => ({ setSidebarWidthPreset: vi.fn() }) },
}));

function createMockStorage(): Storage {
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

let mockStorage: Storage;
let useThemeStore: typeof import('@/store/themeStore').useThemeStore;
let mod: typeof import('@/shell/websiteTheme');
let stops: Array<() => void>;

function start() {
  const stop = mod.startWebsiteTheme();
  stops.push(stop);
  return stop;
}

function seed(value: unknown) {
  mockStorage.setItem(STORAGE_KEY, typeof value === 'string' ? value : JSON.stringify(value));
}

const html = () => document.documentElement;

describe('websiteTheme', () => {
  beforeEach(async () => {
    mockStorage = createMockStorage();
    vi.stubGlobal('localStorage', mockStorage);
    stubMatchMedia();
    html().style.cssText = '';
    html().removeAttribute('data-mode');
    vi.resetModules();
    stops = [];
    useThemeStore = (await import('@/store/themeStore')).useThemeStore;
    mod = await import('@/shell/websiteTheme');
  });

  afterEach(() => {
    for (const stop of stops) stop();
    vi.unstubAllGlobals();
  });

  describe('readStoredTheme', () => {
    it('gives the defaults when nothing is stored', () => {
      expect(mod.readStoredTheme(mockStorage)).toEqual({
        palette: 'rose-pine', mode: 'light', uiScale: 100, statusBarDensity: 'comfortable',
        toolbarButtonSize: 36, nodeTextScale: 1,
      });
    });

    it('restores uiScale from localStorage', () => {
      seed({ palette: 'catppuccin', mode: 'light', uiScale: 110, statusBarDensity: 'expanded' });
      const s = mod.readStoredTheme(mockStorage);
      expect(s.palette).toBe('catppuccin');
      expect(s.mode).toBe('light');
      expect(s.uiScale).toBe(110);
      expect(s.statusBarDensity).toBe('expanded');
    });

    it.each([
      ['large', 105],
      ['small', 80],
      ['medium', 95],
      ['unknown', 100],
    ])('migrates legacy textSize %s to uiScale %i', (textSize, expected) => {
      seed({ palette: 'catppuccin', mode: 'dark', textSize });
      expect(mod.readStoredTheme(mockStorage).uiScale).toBe(expected);
    });

    it('clamps out-of-range uiScale from localStorage', () => {
      seed({ palette: 'rose-pine', mode: 'light', uiScale: 300 });
      expect(mod.readStoredTheme(mockStorage).uiScale).toBe(150);
    });

    it('falls back to comfortable density when localStorage has no statusBarDensity (migration)', () => {
      seed({ palette: 'catppuccin', mode: 'dark', uiScale: 100 });
      expect(mod.readStoredTheme(mockStorage).statusBarDensity).toBe('comfortable');
    });

    it('falls back to comfortable density when stored density is invalid', () => {
      seed({ palette: 'rose-pine', mode: 'light', uiScale: 100, statusBarDensity: 'nonexistent' });
      expect(mod.readStoredTheme(mockStorage).statusBarDensity).toBe('comfortable');
    });

    it('falls back to defaults on corrupt localStorage', () => {
      seed('not-json!!!');
      expect(mod.readStoredTheme(mockStorage).palette).toBe('rose-pine');
    });

    it('keeps a stored palette id it does not know (findPalette falls back at apply time)', () => {
      seed({ palette: 'nonexistent', mode: 'dark', uiScale: 100 });
      expect(mod.readStoredTheme(mockStorage).palette).toBe('nonexistent');
    });

    it('restores toolbarButtonSize and nodeTextScale from localStorage', () => {
      seed({
        palette: 'rose-pine', mode: 'light', uiScale: 120,
        statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167,
      });
      const s = mod.readStoredTheme(mockStorage);
      expect(s.toolbarButtonSize).toBe(44);
      expect(s.nodeTextScale).toBe(1.167);
    });

    it('defaults toolbarButtonSize to 36 and nodeTextScale to 1 when absent (migration)', () => {
      seed({ palette: 'rose-pine', mode: 'light', uiScale: 100, statusBarDensity: 'comfortable' });
      const s = mod.readStoredTheme(mockStorage);
      expect(s.toolbarButtonSize).toBe(36);
      expect(s.nodeTextScale).toBe(1);
    });

    it('defaults the layout sizes when stored values are invalid', () => {
      seed({
        palette: 'rose-pine', mode: 'light', uiScale: 100,
        statusBarDensity: 'comfortable', toolbarButtonSize: 'invalid', nodeTextScale: -1,
      });
      const s = mod.readStoredTheme(mockStorage);
      expect(s.toolbarButtonSize).toBe(36);
      expect(s.nodeTextScale).toBe(1);
    });
  });

  describe('startWebsiteTheme', () => {
    it('(a) applies the stored theme to <html>', () => {
      seed({
        palette: 'catppuccin', mode: 'dark', uiScale: 120,
        statusBarDensity: 'compact', toolbarButtonSize: 44, nodeTextScale: 1.167,
      });
      start();
      const tokens = findPalette('catppuccin').dark;
      for (const [key, value] of Object.entries(tokens)) {
        expect(html().style.getPropertyValue(`--color-${camelToKebab(key)}`)).toBe(value);
      }
      expect(html().dataset.mode).toBe('dark');
      expect(html().style.colorScheme).toBe('dark');
      expect(html().style.fontSize).toBe('19.2px');
      expect(html().style.getPropertyValue('--toolbar-button-size')).toBe('44px');
      expect(html().style.getPropertyValue('--node-text-scale')).toBe('1.167');
      expect(useThemeStore.getState().palette).toBe('catppuccin');
    });

    it('(b) writes nothing to storage: a legacy value stays byte-identical', () => {
      const legacy = '{"palette":"nord","mode":"dark","textSize":"large"}';
      seed(legacy);
      const setItem = vi.spyOn(mockStorage, 'setItem');
      start();
      expect(setItem).not.toHaveBeenCalled();
      expect(mockStorage.getItem(STORAGE_KEY)).toBe(legacy);
      expect(useThemeStore.getState().uiScale).toBe(105);
    });

    it('(c) setPalette persists exactly today\'s six-field JSON and re-applies', () => {
      start();
      useThemeStore.getState().setPalette('catppuccin');
      expect(mockStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({
        palette: 'catppuccin', mode: 'light', uiScale: 100, statusBarDensity: 'comfortable',
        toolbarButtonSize: 36, nodeTextScale: 1,
      }));
      expect(html().style.getPropertyValue('--color-background')).toBe(findPalette('catppuccin').light.background);
    });

    it('a setter saves even when it sets the value already there (a first visit that picks the default)', () => {
      start();
      expect(mockStorage.getItem(STORAGE_KEY)).toBeNull();
      useThemeStore.getState().setPalette('rose-pine');
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!).palette).toBe('rose-pine');
    });

    it('(d) setMode has re-applied by the time it returns', () => {
      start();
      useThemeStore.getState().setMode('dark');
      expect(html().dataset.mode).toBe('dark');
      expect(html().style.colorScheme).toBe('dark');
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!).mode).toBe('dark');
    });

    it('setUiScale persists and re-applies the font size', () => {
      start();
      useThemeStore.getState().setUiScale(120);
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!).uiScale).toBe(120);
      expect(html().style.fontSize).toBe('19.2px');
    });

    it('(e) setStatusBarDensity persists without re-applying', () => {
      start();
      const before = html().style.cssText;
      useThemeStore.getState().setStatusBarDensity('compact');
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!).statusBarDensity).toBe('compact');
      expect(html().style.cssText).toBe(before);
    });

    it('applyLayoutProfile persists the layout sizes and sets the CSS properties', () => {
      start();
      useThemeStore.getState().applyLayoutProfile('spacious');
      const stored = JSON.parse(mockStorage.getItem(STORAGE_KEY)!);
      expect(stored.toolbarButtonSize).toBe(44);
      expect(stored.nodeTextScale).toBe(1.167);
      expect(html().style.getPropertyValue('--toolbar-button-size')).toBe('44px');
      expect(html().style.getPropertyValue('--node-text-scale')).toBe('1.167');
    });

    it('ignores a storage failure when persisting', () => {
      start();
      vi.spyOn(mockStorage, 'setItem').mockImplementation(() => { throw new Error('full'); });
      expect(() => useThemeStore.getState().setMode('dark')).not.toThrow();
      expect(html().dataset.mode).toBe('dark');
    });

    it('(f) mode "system" follows a matchMedia change, and stops after the stop function', () => {
      seed({ palette: 'rose-pine', mode: 'system', uiScale: 100 });
      const stop = start();
      expect(html().dataset.mode).toBe('light');
      expect(mqlListeners).toHaveLength(1);

      mqlMatches = true;
      mqlListeners.forEach((l) => l());
      expect(html().dataset.mode).toBe('dark');

      stop();
      expect(mqlListeners).toHaveLength(0);
    });

    it('moves the system listener when the mode changes', () => {
      start();
      expect(mqlListeners).toHaveLength(0);
      useThemeStore.getState().setMode('system');
      expect(mqlListeners).toHaveLength(1);
      useThemeStore.getState().setMode('dark');
      expect(mqlListeners).toHaveLength(0);
    });

    it('(g) after stop, a setter neither applies nor persists', () => {
      const stop = start();
      stop();
      const before = html().style.cssText;
      const setItem = vi.spyOn(mockStorage, 'setItem');
      useThemeStore.getState().setPalette('catppuccin');
      useThemeStore.getState().setMode('dark');
      expect(setItem).not.toHaveBeenCalled();
      expect(html().style.cssText).toBe(before);
      expect(html().dataset.mode).toBe('light');
    });
  });
});
