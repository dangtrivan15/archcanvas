import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { websiteSettings } from '@/shell/websiteSettings';
import type { Settings } from '@/embed/contract';
import { DEFAULT_SETTINGS } from '@/settings/port';

const SIDEBAR = 'archcanvas:sidebar-width';
const PANELS = 'archcanvas:panel-layout';
const THEME = 'archcanvas:theme';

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

let storage: Storage;

/** What the port holds, once resolved: undefined fields are those it had nothing for. */
function read(): Settings {
  const r = websiteSettings().read();
  return Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
}

/** Makes reading the `localStorage` global itself throw, as a browser with site data blocked does. Returns the restore. */
function blockStorage(): () => void {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { get() { throw new Error('blocked'); }, configurable: true });
  return () => {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete (globalThis as Record<string, unknown>).localStorage;
  };
}

describe('websiteSettings', () => {
  beforeEach(() => {
    storage = createMockStorage();
    vi.stubGlobal('localStorage', storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  describe('read', () => {
    it('gives no fields for an empty storage', () => {
      expect(read()).toEqual({});
    });

    it('reads the bare sidebar string', () => {
      storage.setItem(SIDEBAR, 'wide');
      expect(read()).toEqual({ sidebarWidth: 'wide' });
    });

    it('hands an unknown sidebar string on, for resolve to reject', () => {
      storage.setItem(SIDEBAR, 'extra-wide');
      expect(read()).toEqual({ sidebarWidth: 'extra-wide' });
    });

    it('reads the three-field panel layout', () => {
      storage.setItem(PANELS, JSON.stringify({ leftCollapsed: true, rightCollapsed: false, showStatusBar: false }));
      expect(read()).toEqual({ leftPanelCollapsed: true, rightPanelCollapsed: false, showStatusBar: false });
    });

    it('reads the older two-field panel layout', () => {
      storage.setItem(PANELS, JSON.stringify({ leftCollapsed: true, rightCollapsed: true }));
      expect(read()).toEqual({ leftPanelCollapsed: true, rightPanelCollapsed: true });
    });

    it('reads the layout half of the theme JSON', () => {
      storage.setItem(THEME, JSON.stringify({
        palette: 'nord', mode: 'dark', uiScale: 110, statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167,
      }));
      expect(read()).toEqual({ statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167 });
    });

    it('hands invalid theme layout values on, for resolve to default', () => {
      storage.setItem(THEME, JSON.stringify({ statusBarDensity: 'nope', toolbarButtonSize: 'x', nodeTextScale: -1 }));
      expect(read()).toEqual({ statusBarDensity: 'nope', toolbarButtonSize: 'x', nodeTextScale: -1 });
    });

    it.each([PANELS, THEME])('gives no fields from corrupt JSON in %s', (key) => {
      storage.setItem(key, 'not-json!!!');
      expect(read()).toEqual({});
    });

    it('a theme key that is only a legacy textSize gives no layout fields', () => {
      storage.setItem(THEME, JSON.stringify({ palette: 'nord', mode: 'dark', textSize: 'large' }));
      expect(read()).toEqual({});
    });

    it('reads nothing when storage throws', () => {
      storage.getItem = () => { throw new Error('denied'); };
      expect(read()).toEqual({});
    });

    it('one corrupt key leaves the others readable', () => {
      storage.setItem(PANELS, '{');
      storage.setItem(SIDEBAR, 'narrow');
      expect(read()).toEqual({ sidebarWidth: 'narrow' });
    });
  });

  describe('write', () => {
    const next = { ...DEFAULT_SETTINGS };

    it('writes the sidebar width as the bare string', () => {
      websiteSettings().write({ ...next, sidebarWidth: 'narrow' }, { sidebarWidth: 'narrow' });
      expect(storage.getItem(SIDEBAR)).toBe('narrow');
    });

    it('writes the panel layout in its three-field format', () => {
      websiteSettings().write({ ...next, leftPanelCollapsed: true }, { leftPanelCollapsed: true });
      expect(storage.getItem(PANELS)).toBe(JSON.stringify({ leftCollapsed: true, rightCollapsed: false, showStatusBar: true }));
    });

    it('writes the layout fields into the theme key', () => {
      websiteSettings().write({ ...next, statusBarDensity: 'compact' }, { statusBarDensity: 'compact' });
      expect(JSON.parse(storage.getItem(THEME)!)).toEqual({ statusBarDensity: 'compact', toolbarButtonSize: 36, nodeTextScale: 1 });
    });

    it('a left-panel toggle leaves the other keys as stored, and absent keys absent', () => {
      storage.setItem(SIDEBAR, 'wide');
      const themeJson = '{"palette":"nord","mode":"dark","textSize":"large"}';
      storage.setItem(THEME, themeJson);
      websiteSettings().write({ ...next, leftPanelCollapsed: true }, { leftPanelCollapsed: true });
      expect(storage.getItem(SIDEBAR)).toBe('wide');
      expect(storage.getItem(THEME)).toBe(themeJson);

      storage.removeItem(SIDEBAR);
      storage.removeItem(THEME);
      websiteSettings().write({ ...next, showStatusBar: false }, { showStatusBar: false });
      expect(storage.getItem(SIDEBAR)).toBeNull();
      expect(storage.getItem(THEME)).toBeNull();
    });

    it('a sidebar save leaves the panel and theme keys alone', () => {
      websiteSettings().write({ ...next, sidebarWidth: 'wide' }, { sidebarWidth: 'wide' });
      expect(storage.getItem(PANELS)).toBeNull();
      expect(storage.getItem(THEME)).toBeNull();
    });

    it('a save that sets a field to its current value still writes that field\'s key', () => {
      websiteSettings().write({ ...next }, { sidebarWidth: 'standard' });
      expect(storage.getItem(SIDEBAR)).toBe('standard');
      websiteSettings().write({ ...next }, { statusBarDensity: 'comfortable' });
      expect(storage.getItem(THEME)).not.toBeNull();
      websiteSettings().write({ ...next }, { showStatusBar: true });
      expect(storage.getItem(PANELS)).not.toBeNull();
    });

    it('a layout-profile save writes the sidebar-free theme fields and nothing else', () => {
      storage.setItem(SIDEBAR, 'wide');
      websiteSettings().write(
        { ...next, statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167 },
        { statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167 },
      );
      expect(storage.getItem(SIDEBAR)).toBe('wide');
      expect(storage.getItem(PANELS)).toBeNull();
    });

    it('the theme key keeps palette, mode, uiScale and a legacy textSize', () => {
      storage.setItem(THEME, JSON.stringify({ palette: 'nord', mode: 'dark', uiScale: 110, textSize: 'large', other: 1 }));
      websiteSettings().write({ ...next, toolbarButtonSize: 44 }, { toolbarButtonSize: 44 });
      expect(JSON.parse(storage.getItem(THEME)!)).toEqual({
        palette: 'nord', mode: 'dark', uiScale: 110, textSize: 'large', other: 1,
        statusBarDensity: 'comfortable', toolbarButtonSize: 44, nodeTextScale: 1,
      });
    });

    it('replaces a corrupt theme key with the layout fields', () => {
      storage.setItem(THEME, 'not-json');
      websiteSettings().write({ ...next }, { nodeTextScale: 1 });
      expect(JSON.parse(storage.getItem(THEME)!)).toEqual({ statusBarDensity: 'comfortable', toolbarButtonSize: 36, nodeTextScale: 1 });
    });

    it('a storage that throws breaks nothing', () => {
      storage.setItem = () => { throw new Error('full'); };
      storage.getItem = () => { throw new Error('denied'); };
      const p = websiteSettings();
      expect(() => p.write({ ...next }, { sidebarWidth: 'wide', showStatusBar: true, nodeTextScale: 1 })).not.toThrow();
      expect(() => p.read()).not.toThrow();
    });

    it('a panel save keeps the other panel fields as stored', () => {
      storage.setItem(PANELS, '{"leftCollapsed":true,"rightCollapsed":false,"showStatusBar":true}');
      // this tab's snapshot never saw the other tab's fold
      websiteSettings().write({ ...next, leftPanelCollapsed: false, showStatusBar: false }, { showStatusBar: false });
      expect(storage.getItem(PANELS)).toBe('{"leftCollapsed":true,"rightCollapsed":false,"showStatusBar":false}');
    });

    it('a panel save over a corrupt or non-boolean key falls back to the defaults for the fields it does not name', () => {
      storage.setItem(PANELS, 'nope');
      websiteSettings().write({ ...next, rightPanelCollapsed: true }, { rightPanelCollapsed: true });
      expect(storage.getItem(PANELS)).toBe('{"leftCollapsed":false,"rightCollapsed":true,"showStatusBar":true}');
      storage.setItem(PANELS, '{"leftCollapsed":"yes","showStatusBar":false}');
      websiteSettings().write({ ...next, rightPanelCollapsed: true }, { rightPanelCollapsed: true });
      expect(storage.getItem(PANELS)).toBe('{"leftCollapsed":false,"rightCollapsed":true,"showStatusBar":false}');
    });

    it('reads and writes without throwing where reading the localStorage global throws', () => {
      const restore = blockStorage();
      try {
        const p = websiteSettings();
        expect(() => p.read()).not.toThrow();
        expect(read()).toEqual({});
        expect(() => p.write({ ...next }, { sidebarWidth: 'wide', showStatusBar: true, nodeTextScale: 1 })).not.toThrow();
      } finally {
        restore();
      }
    });
  });
});
