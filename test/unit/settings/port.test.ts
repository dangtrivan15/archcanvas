import { describe, it, expect, expectTypeOf, beforeEach, afterEach, vi } from 'vitest';
import type { Settings } from '@/embed/contract';
import type { SidebarWidthPreset, StatusBarDensity } from '@/core/theme/layoutProfiles';

let port: typeof import('@/settings/port');
let install: typeof import('@/settings/install');
let ui: typeof import('@/store/uiStore');
let theme: typeof import('@/store/themeStore');

describe('settings port', () => {
  beforeEach(async () => {
    vi.resetModules();
    port = await import('@/settings/port');
    install = await import('@/settings/install');
    ui = await import('@/store/uiStore');
    theme = await import('@/store/themeStore');
  });
  afterEach(() => vi.restoreAllMocks());

  it("the contract's layout fields are the workbench's own presets", () => {
    expectTypeOf<Required<Settings>['sidebarWidth']>().toEqualTypeOf<SidebarWidthPreset>();
    expectTypeOf<Required<Settings>['statusBarDensity']>().toEqualTypeOf<StatusBarDensity>();
  });

  describe('resolveSettings', () => {
    it('gives the defaults for nothing', () => {
      expect(port.resolveSettings({})).toEqual({
        leftPanelCollapsed: false, rightPanelCollapsed: false, showStatusBar: true,
        sidebarWidth: 'standard', statusBarDensity: 'comfortable', toolbarButtonSize: 36, nodeTextScale: 1,
      });
      expect(port.DEFAULT_SETTINGS).toEqual(port.resolveSettings({}));
    });

    it('keeps valid values', () => {
      const all: Required<Settings> = {
        leftPanelCollapsed: true, rightPanelCollapsed: true, showStatusBar: false,
        sidebarWidth: 'wide', statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167,
      };
      expect(port.resolveSettings(all)).toEqual(all);
    });

    it('takes the default for each field of the wrong type', () => {
      const bad = {
        leftPanelCollapsed: 'yes', rightPanelCollapsed: 1, showStatusBar: null,
        sidebarWidth: 3, statusBarDensity: {}, toolbarButtonSize: '44', nodeTextScale: true,
      } as unknown as Settings;
      expect(port.resolveSettings(bad)).toEqual(port.DEFAULT_SETTINGS);
    });

    it('takes the default for an unknown preset or density', () => {
      const r = port.resolveSettings({ sidebarWidth: 'extra-wide', statusBarDensity: 'huge' } as unknown as Settings);
      expect(r.sidebarWidth).toBe('standard');
      expect(r.statusBarDensity).toBe('comfortable');
    });

    it.each([0, -1, -0.5])('takes the default for the number %s', (n) => {
      const r = port.resolveSettings({ toolbarButtonSize: n, nodeTextScale: n });
      expect(r.toolbarButtonSize).toBe(36);
      expect(r.nodeTextScale).toBe(1);
    });

    it('resolves each field on its own', () => {
      const r = port.resolveSettings({ leftPanelCollapsed: true, sidebarWidth: 'bogus' } as unknown as Settings);
      expect(r.leftPanelCollapsed).toBe(true);
      expect(r.sidebarWidth).toBe('standard');
    });
  });

  describe('memorySettings', () => {
    it('reads its seed, then the last write, and calls onWrite', () => {
      const onWrite = vi.fn();
      const p = port.memorySettings({ showStatusBar: false }, onWrite);
      expect(p.read()).toEqual({ showStatusBar: false });
      const next = { ...port.DEFAULT_SETTINGS, leftPanelCollapsed: true };
      p.write(next, { leftPanelCollapsed: true });
      expect(p.read()).toEqual(next);
      expect(onWrite).toHaveBeenCalledWith(next);
    });

    it('reads nothing with no seed', () => {
      expect(port.memorySettings().read()).toEqual({});
    });
  });

  describe('before any port is installed', () => {
    it('saveSettings never calls a localStorage method (the embed-shaped case)', () => {
      const calls: string[] = [];
      for (const method of ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const) {
        vi.spyOn(Storage.prototype, method).mockImplementation(() => { calls.push(method); return null; });
        vi.spyOn(localStorage, method as never).mockImplementation((() => { calls.push(method); return null; }) as never);
      }
      port.saveSettings({ showStatusBar: false });
      port.saveSettings({ sidebarWidth: 'wide' });
      expect(port.currentSettings().showStatusBar).toBe(false);
      expect(calls).toEqual([]);
    });

    it('starts at the defaults', () => {
      expect(port.currentSettings()).toEqual(port.DEFAULT_SETTINGS);
    });

    it('importing the stores reads no storage', async () => {
      const calls: string[] = [];
      for (const method of ['getItem', 'setItem'] as const) {
        vi.spyOn(localStorage, method as never).mockImplementation((() => { calls.push(method); return null; }) as never);
      }
      vi.resetModules();
      await import('@/store/uiStore');
      await import('@/store/themeStore');
      expect(calls).toEqual([]);
    });
  });

  describe('installSettings', () => {
    it('seeds both stores from the port', () => {
      install.installSettings(port.memorySettings({
        leftPanelCollapsed: true, rightPanelCollapsed: true, showStatusBar: false, sidebarWidth: 'wide',
        statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167,
      }));
      expect(ui.useUiStore.getState()).toMatchObject({
        leftPanelCollapsed: true, rightPanelCollapsed: true, showStatusBar: false, sidebarWidthPreset: 'wide',
      });
      expect(theme.useThemeStore.getState()).toMatchObject({
        statusBarDensity: 'expanded', toolbarButtonSize: 44, nodeTextScale: 1.167,
      });
      expect(port.currentSettings().sidebarWidth).toBe('wide');
    });

    it('resolves what the port holds, so invalid fields take their defaults', () => {
      install.installSettings(port.memorySettings({ sidebarWidth: 'x', toolbarButtonSize: -2 } as unknown as Settings));
      expect(ui.useUiStore.getState().sidebarWidthPreset).toBe('standard');
      expect(theme.useThemeStore.getState().toolbarButtonSize).toBe(36);
    });

    it('does not write to the port', () => {
      const onWrite = vi.fn();
      install.installSettings(port.memorySettings({ showStatusBar: false }, onWrite));
      expect(onWrite).not.toHaveBeenCalled();
    });
  });

  describe('saveSettings', () => {
    it('merges into what is current and hands the port every setting, with the fields it named', () => {
      const writes: Array<[Required<Settings>, Partial<Settings>]> = [];
      install.installSettings({ read: () => ({ leftPanelCollapsed: true }), write: (n, c) => { writes.push([n, c]); } });
      port.saveSettings({ showStatusBar: false });
      port.saveSettings({ sidebarWidth: 'narrow' });
      expect(writes).toEqual([
        [{ ...port.DEFAULT_SETTINGS, leftPanelCollapsed: true, showStatusBar: false }, { showStatusBar: false }],
        [{ ...port.DEFAULT_SETTINGS, leftPanelCollapsed: true, showStatusBar: false, sidebarWidth: 'narrow' }, { sidebarWidth: 'narrow' }],
      ]);
    });
  });
});
