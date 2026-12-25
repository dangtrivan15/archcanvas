import { describe, it, expect, vi } from 'vitest';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { Settings } from '@/embed/contract';
import { DEFAULT_SETTINGS } from '@/settings/port';
import { recordingPort } from '../../helpers/settingsPort';

/** Wrap a mock PanelImperativeHandle in a RefObject. */
function mockPanelRef(collapsed = false): { current: PanelImperativeHandle } {
  let _collapsed = collapsed;
  return {
    current: {
      collapse: () => { _collapsed = true; },
      expand: () => { _collapsed = false; },
      getSize: () => ({ asPercentage: _collapsed ? 0 : 20, inPixels: _collapsed ? 0 : 300 }),
      isCollapsed: () => _collapsed,
      resize: () => {},
    },
  };
}

/** A fresh store, installed from a recording port holding `seed`. */
async function setup(seed: Settings = {}) {
  vi.resetModules();
  const { useUiStore } = await import('@/store/uiStore');
  const { installSettings } = await import('@/settings/install');
  const { port, writes } = recordingPort(seed);
  installSettings(port);
  return { useUiStore, writes };
}

describe('uiStore — panel layout persistence', () => {
  describe('defaults', () => {
    it('defaults to leftCollapsed=false, rightCollapsed=false, showStatusBar=true when the port holds nothing', async () => {
      const { useUiStore } = await setup();
      expect(useUiStore.getState().leftPanelCollapsed).toBe(false);
      expect(useUiStore.getState().rightPanelCollapsed).toBe(false);
      expect(useUiStore.getState().showStatusBar).toBe(true);
    });

    it('restores the panel layout the port holds', async () => {
      const { useUiStore } = await setup({ leftPanelCollapsed: true, rightPanelCollapsed: true, showStatusBar: false });
      expect(useUiStore.getState().leftPanelCollapsed).toBe(true);
      expect(useUiStore.getState().rightPanelCollapsed).toBe(true);
      expect(useUiStore.getState().showStatusBar).toBe(false);
    });

    it('falls back to defaults for invalid fields', async () => {
      const { useUiStore } = await setup({ leftPanelCollapsed: 'yes', rightPanelCollapsed: 1, showStatusBar: null } as unknown as Settings);
      expect(useUiStore.getState().leftPanelCollapsed).toBe(false);
      expect(useUiStore.getState().rightPanelCollapsed).toBe(false);
      expect(useUiStore.getState().showStatusBar).toBe(true);
    });

    it('falls back to defaults for partial / missing fields', async () => {
      const { useUiStore } = await setup({ leftPanelCollapsed: true });
      expect(useUiStore.getState().leftPanelCollapsed).toBe(true);
      expect(useUiStore.getState().rightPanelCollapsed).toBe(false); // default
      expect(useUiStore.getState().showStatusBar).toBe(true); // default
    });

    it('holds the defaults before any port is installed', async () => {
      vi.resetModules();
      const { useUiStore } = await import('@/store/uiStore');
      expect(useUiStore.getState().leftPanelCollapsed).toBe(false);
      expect(useUiStore.getState().rightPanelCollapsed).toBe(false);
      expect(useUiStore.getState().showStatusBar).toBe(true);
    });
  });

  describe('saving on toggle', () => {
    it('toggleStatusBar saves the new value, one save per toggle', async () => {
      const { useUiStore, writes } = await setup();

      useUiStore.getState().toggleStatusBar();
      useUiStore.getState().toggleStatusBar();
      expect(writes.map((w) => w.change)).toEqual([{ showStatusBar: false }, { showStatusBar: true }]);
      expect(writes[0].next).toEqual({ ...DEFAULT_SETTINGS, showStatusBar: false });
      expect(writes[1].next).toEqual(DEFAULT_SETTINGS);
    });

    it('toggleLeftPanel saves the new collapsed state', async () => {
      const { useUiStore, writes } = await setup();
      useUiStore.getState().setLeftPanelRef(mockPanelRef(false));

      useUiStore.getState().toggleLeftPanel();
      expect(writes).toHaveLength(1);
      expect(writes[0].change).toEqual({ leftPanelCollapsed: true });
      expect(writes[0].next).toEqual({ ...DEFAULT_SETTINGS, leftPanelCollapsed: true });
    });

    it('toggleRightPanel saves the new collapsed state', async () => {
      const { useUiStore, writes } = await setup();
      useUiStore.getState().setRightPanelRef(mockPanelRef(false));

      useUiStore.getState().toggleRightPanel();
      expect(writes).toHaveLength(1);
      expect(writes[0].change).toEqual({ rightPanelCollapsed: true });
      expect(writes[0].next).toEqual({ ...DEFAULT_SETTINGS, rightPanelCollapsed: true });
    });

    it('a save keeps the other fields the port held', async () => {
      const { useUiStore, writes } = await setup({ showStatusBar: false, sidebarWidth: 'wide' });
      useUiStore.getState().setLeftPanelRef(mockPanelRef(false));
      useUiStore.getState().toggleLeftPanel();
      expect(writes[0].next).toEqual({ ...DEFAULT_SETTINGS, showStatusBar: false, sidebarWidth: 'wide', leftPanelCollapsed: true });
    });

    it('openRightPanel expands without saving, as before', async () => {
      const { useUiStore, writes } = await setup({ rightPanelCollapsed: true });
      useUiStore.getState().setRightPanelRef(mockPanelRef(true));
      useUiStore.getState().openRightPanel();
      expect(useUiStore.getState().rightPanelCollapsed).toBe(false);
      expect(writes).toEqual([]);
    });
  });
});
