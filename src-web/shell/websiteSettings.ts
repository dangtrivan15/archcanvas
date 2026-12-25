// The website's settings port: today's three localStorage keys, in today's formats. A save writes only the
// keys that hold the fields it names, and the theme key keeps the fields it holds that are not layout.
import type { Settings } from '@/embed/contract';
import { DEFAULT_SETTINGS, type SettingsPort } from '@/settings/port';
import { THEME_STORAGE_KEY } from './websiteTheme';

const SIDEBAR_WIDTH_STORAGE_KEY = 'archcanvas:sidebar-width';
const PANEL_LAYOUT_STORAGE_KEY = 'archcanvas:panel-layout';

function readJson(key: string): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function websiteSettings(): SettingsPort {
  return {
    read() {
      const out: Record<string, unknown> = {};
      try {
        const width = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
        if (width !== null) out.sidebarWidth = width;
      } catch {
        // localStorage unavailable: no fields from this key
      }
      const panels = readJson(PANEL_LAYOUT_STORAGE_KEY);
      out.leftPanelCollapsed = panels.leftCollapsed;
      out.rightPanelCollapsed = panels.rightCollapsed;
      out.showStatusBar = panels.showStatusBar;
      const theme = readJson(THEME_STORAGE_KEY);
      out.statusBarDensity = theme.statusBarDensity;
      out.toolbarButtonSize = theme.toolbarButtonSize;
      out.nodeTextScale = theme.nodeTextScale;
      return out as Settings;
    },

    write(next, change) {
      try {
        if ('sidebarWidth' in change) localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, next.sidebarWidth);
        if ('leftPanelCollapsed' in change || 'rightPanelCollapsed' in change || 'showStatusBar' in change) {
          // As stored, so another tab's fold survives: only the fields named in `change` come from `next`.
          const stored = readJson(PANEL_LAYOUT_STORAGE_KEY);
          const flag = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
          const layout = {
            leftCollapsed: flag(stored.leftCollapsed, DEFAULT_SETTINGS.leftPanelCollapsed),
            rightCollapsed: flag(stored.rightCollapsed, DEFAULT_SETTINGS.rightPanelCollapsed),
            showStatusBar: flag(stored.showStatusBar, DEFAULT_SETTINGS.showStatusBar),
          };
          if ('leftPanelCollapsed' in change) layout.leftCollapsed = next.leftPanelCollapsed;
          if ('rightPanelCollapsed' in change) layout.rightCollapsed = next.rightPanelCollapsed;
          if ('showStatusBar' in change) layout.showStatusBar = next.showStatusBar;
          localStorage.setItem(PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
        }
        if ('statusBarDensity' in change || 'toolbarButtonSize' in change || 'nodeTextScale' in change) {
          localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({
            ...readJson(THEME_STORAGE_KEY),
            statusBarDensity: next.statusBarDensity,
            toolbarButtonSize: next.toolbarButtonSize,
            nodeTextScale: next.nodeTextScale,
          }));
        }
      } catch {
        // localStorage full or unavailable — ignore
      }
    },
  };
}
