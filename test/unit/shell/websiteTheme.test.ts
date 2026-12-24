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
  useUiStore: { getState: () => ({ setSidebarWidthPreset: vi.fn() }), setState: vi.fn() },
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

/** Makes reading the `localStorage` global itself throw, as a browser with site data blocked does. Returns the restore. */
function blockStorage(): () => void {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { get() { throw new Error('blocked'); }, configurable: true });
  return () => {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete (globalThis as Record<string, unknown>).localStorage;
  };
}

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
      expect(mod.readStoredTheme(mockStorage)).toEqual({ palette: 'rose-pine', mode: 'light', uiScale: 100 });
    });

    it('restores uiScale from localStorage', () => {
      seed({ palette: 'catppuccin', mode: 'light', uiScale: 110, statusBarDensity: 'expanded', toolbarButtonSize: 44 });
      const s = mod.readStoredTheme(mockStorage);
      expect(s.palette).toBe('catppuccin');
      expect(s.mode).toBe('light');
      expect(s.uiScale).toBe(110);
      // the layout fields are the settings port's, not the theme's
      expect(s).toEqual({ palette: 'catppuccin', mode: 'light', uiScale: 110 });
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

    it('falls back to defaults on corrupt localStorage', () => {
      seed('not-json!!!');
      expect(mod.readStoredTheme(mockStorage).palette).toBe('rose-pine');
    });

    it('keeps a stored palette id it does not know (findPalette falls back at apply time)', () => {
      seed({ palette: 'nonexistent', mode: 'dark', uiScale: 100 });
      expect(mod.readStoredTheme(mockStorage).palette).toBe('nonexistent');
    });
  });

  describe('startWebsiteTheme', () => {
    it('(a) applies the stored theme to <html>', () => {
      seed({ palette: 'catppuccin', mode: 'dark', uiScale: 120 });
      // installSettings has seeded the sizing before the theme starts
      useThemeStore.setState({ toolbarButtonSize: 44, nodeTextScale: 1.167 });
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

    it('a stored size reaches <html> once settings are installed and the theme started (main.tsx order), and nothing is written', async () => {
      const legacy = '{"palette":"nord","mode":"dark","textSize":"large","toolbarButtonSize":44,"nodeTextScale":1.167}';
      seed(legacy);
      const { installSettings } = await import('@/settings/install');
      const { websiteSettings } = await import('@/shell/websiteSettings');
      const setItem = vi.spyOn(mockStorage, 'setItem');
      installSettings(websiteSettings());
      start();
      expect(html().style.getPropertyValue('--toolbar-button-size')).toBe('44px');
      expect(html().style.getPropertyValue('--node-text-scale')).toBe('1.167');
      expect(setItem).not.toHaveBeenCalled();
      expect(mockStorage.getItem(STORAGE_KEY)).toBe(legacy);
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

    it('(c) setPalette persists palette, mode and uiScale, merged into what the key holds, and re-applies', () => {
      seed({ palette: 'nord', mode: 'dark', textSize: 'large', statusBarDensity: 'compact', toolbarButtonSize: 44, nodeTextScale: 1.167 });
      start();
      useThemeStore.getState().setPalette('catppuccin');
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!)).toEqual({
        palette: 'catppuccin', mode: 'dark', uiScale: 105, textSize: 'large',
        statusBarDensity: 'compact', toolbarButtonSize: 44, nodeTextScale: 1.167,
      });
      expect(html().style.getPropertyValue('--color-background')).toBe(findPalette('catppuccin').dark.background);
    });

    it('a first save writes exactly the three theme fields', () => {
      start();
      useThemeStore.getState().setPalette('catppuccin');
      expect(mockStorage.getItem(STORAGE_KEY)).toBe(JSON.stringify({ palette: 'catppuccin', mode: 'light', uiScale: 100 }));
    });

    it('corrupt JSON under the key is replaced by the three theme fields', () => {
      seed('not-json!!!');
      start();
      useThemeStore.getState().setMode('dark');
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!)).toEqual({ palette: 'rose-pine', mode: 'dark', uiScale: 100 });
    });

    it.each([
      ['nodeTextScale', { nodeTextScale: 1.167 }, '--node-text-scale', '1.167'],
      ['toolbarButtonSize', { toolbarButtonSize: 44 }, '--toolbar-button-size', '44px'],
    ])('a change to only %s re-applies its sizing variable', (_name, patch, variable, value) => {
      start();
      expect(html().style.getPropertyValue(variable)).not.toBe(value);
      useThemeStore.setState(patch);
      expect(html().style.getPropertyValue(variable)).toBe(value);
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

    it('(e) setStatusBarDensity does not re-apply', () => {
      start();
      const before = html().style.cssText;
      useThemeStore.getState().setStatusBarDensity('compact');
      expect(html().style.cssText).toBe(before);
    });

    it('applyLayoutProfile sets the CSS properties', () => {
      start();
      useThemeStore.getState().applyLayoutProfile('spacious');
      expect(html().style.getPropertyValue('--toolbar-button-size')).toBe('44px');
      expect(html().style.getPropertyValue('--node-text-scale')).toBe('1.167');
      expect(html().style.fontSize).toBe('19.2px');
    });

    it('a layout-profile change leaves palette, mode and uiScale in the key', async () => {
      const { setSettingsPort, DEFAULT_SETTINGS } = await import('@/settings/port');
      const { websiteSettings } = await import('@/shell/websiteSettings');
      setSettingsPort(websiteSettings(), DEFAULT_SETTINGS);
      seed({ palette: 'nord', mode: 'dark', uiScale: 90 });
      start();
      useThemeStore.getState().applyLayoutProfile('spacious');
      expect(JSON.parse(mockStorage.getItem(STORAGE_KEY)!)).toMatchObject({
        palette: 'nord', mode: 'dark', uiScale: 120, statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167,
      });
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

    it('starts with the defaults where reading the localStorage global throws, and a later change does not throw', () => {
      const restore = blockStorage();
      try {
        expect(() => start()).not.toThrow();
        expect(useThemeStore.getState().palette).toBe('rose-pine');
        expect(html().dataset.mode).toBe('light');
        expect(() => useThemeStore.setState({ uiScale: 120 })).not.toThrow();
      } finally {
        restore();
      }
    });
  });
});
