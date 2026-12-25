import { describe, it, expect, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@/settings/port';
import { recordingPort } from '../../helpers/settingsPort';

import type { PanelImperativeHandle } from 'react-resizable-panels';

/** Wrap a mock PanelImperativeHandle in a RefObject. */
function mockPanelRef(collapsed = false): { current: PanelImperativeHandle } {
  let _collapsed = collapsed;
  let _lastResizeArg: number | string | undefined;
  return {
    current: {
      collapse: () => { _collapsed = true; },
      expand: () => { _collapsed = false; },
      getSize: () => ({ asPercentage: _collapsed ? 0 : 20, inPixels: _collapsed ? 0 : 300 }),
      isCollapsed: () => _collapsed,
      resize: (size: number | string) => { _lastResizeArg = size; },
      get _lastResizeArg() { return _lastResizeArg; },
    } as PanelImperativeHandle & { _lastResizeArg: number | string | undefined },
  };
}

type Mods = { useUiStore: typeof import('@/store/uiStore').useUiStore; SIDEBAR_WIDTH_PRESETS: typeof import('@/store/uiStore').SIDEBAR_WIDTH_PRESETS; _resetPanelRefs: () => void };

/** A fresh store, installed from a recording port holding `seed`. */
async function setup(seed: import('@/embed/contract').Settings = {}): Promise<Mods & { writes: ReturnType<typeof recordingPort>['writes'] }> {
  vi.resetModules();
  const ui = await import('@/store/uiStore');
  const { installSettings } = await import('@/settings/install');
  const { port, writes } = recordingPort(seed);
  installSettings(port);
  return { ...ui, writes };
}

describe('uiStore — sidebar width presets', () => {
  describe('defaults', () => {
    it('defaults to standard when the port holds nothing', async () => {
      const { useUiStore } = await setup();
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');
    });

    it('restores the preset the port holds', async () => {
      const { useUiStore } = await setup({ sidebarWidth: 'wide' });
      expect(useUiStore.getState().sidebarWidthPreset).toBe('wide');
    });

    it('falls back to standard for an invalid value', async () => {
      const { useUiStore } = await setup({ sidebarWidth: 'extra-wide' as never });
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');
    });

    it('is standard before any port is installed, and the import saves nothing', async () => {
      vi.resetModules();
      const { useUiStore } = await import('@/store/uiStore');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');
    });
  });

  describe('setSidebarWidthPreset', () => {
    it('updates state and saves the width', async () => {
      const { useUiStore, writes } = await setup();
      useUiStore.getState().setSidebarWidthPreset('narrow');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('narrow');
      expect(writes).toHaveLength(1);
      expect(writes[0].change).toEqual({ sidebarWidth: 'narrow' });
      expect(writes[0].next).toEqual({ ...DEFAULT_SETTINGS, sidebarWidth: 'narrow' });
    });

    it('calls resize on the right panel ref', async () => {
      const { useUiStore, SIDEBAR_WIDTH_PRESETS } = await setup();
      const ref = mockPanelRef(false);
      useUiStore.getState().setRightPanelRef(ref);
      useUiStore.getState().setSidebarWidthPreset('wide');
      expect((ref.current as unknown as { _lastResizeArg: string })._lastResizeArg).toBe(SIDEBAR_WIDTH_PRESETS.wide.defaultSize);
    });

    it('expands a collapsed panel before resizing', async () => {
      const { useUiStore, writes } = await setup();
      const ref = mockPanelRef(true);
      useUiStore.getState().setRightPanelRef(ref);
      useUiStore.getState().setSidebarWidthPreset('wide');
      expect(ref.current.isCollapsed()).toBe(false);
      expect(useUiStore.getState().rightPanelCollapsed).toBe(false);
      // the expand is not saved, as before: only the width is
      expect(writes.map((w) => w.change)).toEqual([{ sidebarWidth: 'wide' }]);
    });

    it('is safe to call before panel ref is set', async () => {
      const { useUiStore, _resetPanelRefs } = await setup();
      _resetPanelRefs();
      // Should not throw
      useUiStore.getState().setSidebarWidthPreset('narrow');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('narrow');
    });
  });

  describe('cycleSidebarWidth', () => {
    it('cycles forward: standard → wide → narrow → standard', async () => {
      const { useUiStore } = await setup();
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');

      useUiStore.getState().cycleSidebarWidth('forward');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('wide');

      useUiStore.getState().cycleSidebarWidth('forward');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('narrow');

      useUiStore.getState().cycleSidebarWidth('forward');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');
    });

    it('cycles backward: standard → narrow → wide → standard', async () => {
      const { useUiStore } = await setup();
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');

      useUiStore.getState().cycleSidebarWidth('backward');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('narrow');

      useUiStore.getState().cycleSidebarWidth('backward');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('wide');

      useUiStore.getState().cycleSidebarWidth('backward');
      expect(useUiStore.getState().sidebarWidthPreset).toBe('standard');
    });

    it('defaults to forward direction', async () => {
      const { useUiStore } = await setup();
      useUiStore.getState().cycleSidebarWidth();
      expect(useUiStore.getState().sidebarWidthPreset).toBe('wide');
    });

    it('saves each cycle step', async () => {
      const { useUiStore, writes } = await setup();

      useUiStore.getState().cycleSidebarWidth('forward');
      useUiStore.getState().cycleSidebarWidth('forward');
      expect(writes.map((w) => w.change)).toEqual([{ sidebarWidth: 'wide' }, { sidebarWidth: 'narrow' }]);
      expect(writes[1].next.sidebarWidth).toBe('narrow');
    });
  });

  describe('SIDEBAR_WIDTH_PRESETS', () => {
    it('exports the preset configuration', async () => {
      const { SIDEBAR_WIDTH_PRESETS } = await setup();
      expect(SIDEBAR_WIDTH_PRESETS.narrow.defaultSize).toBe('18%');
      expect(SIDEBAR_WIDTH_PRESETS.standard.defaultSize).toBe('26%');
      expect(SIDEBAR_WIDTH_PRESETS.wide.defaultSize).toBe('35%');
      expect(SIDEBAR_WIDTH_PRESETS.narrow.minSize).toBe('160px');
      expect(SIDEBAR_WIDTH_PRESETS.standard.minSize).toBe('220px');
      expect(SIDEBAR_WIDTH_PRESETS.wide.minSize).toBe('300px');
    });
  });
});
