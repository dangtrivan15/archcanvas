import { resolveSettings, setSettingsPort, type SettingsPort } from './port';
import { useUiStore } from '@/store/uiStore';
import { useThemeStore } from '@/store/themeStore';

/**
 * Makes `port` the page's settings port and puts what it holds into the stores. The shell calls it before the
 * first render; the embed (Phase 5) calls it at each mount.
 */
export function installSettings(port: SettingsPort): void {
  const s = resolveSettings(port.read());
  setSettingsPort(port, s);
  useUiStore.setState({
    leftPanelCollapsed: s.leftPanelCollapsed,
    rightPanelCollapsed: s.rightPanelCollapsed,
    showStatusBar: s.showStatusBar,
    sidebarWidthPreset: s.sidebarWidth,
  });
  useThemeStore.setState({
    statusBarDensity: s.statusBarDensity,
    toolbarButtonSize: s.toolbarButtonSize,
    nodeTextScale: s.nodeTextScale,
  });
}
