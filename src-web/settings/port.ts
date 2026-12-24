// The workbench's layout settings, read and written through one port per page. Nothing here knows where they
// are kept: the website's port keeps them in the browser's storage (shell/websiteSettings), a host's port in whatever
// it chooses. Before a port is installed the port is memory, so nothing is ever read or written elsewhere.
// The embed contract (src-web/embed/contract.ts) will take over the declaration of `Settings`.
import type { SidebarWidthPreset, StatusBarDensity } from '@/core/theme/layoutProfiles';

export interface Settings {
  leftPanelCollapsed?: boolean;
  rightPanelCollapsed?: boolean;
  showStatusBar?: boolean;
  sidebarWidth?: SidebarWidthPreset;
  statusBarDensity?: StatusBarDensity;
  toolbarButtonSize?: number;
  nodeTextScale?: number;
}

export interface SettingsPort {
  /** What is saved: any field may be missing or invalid, and takes its default. */
  read(): Settings;
  /**
   * `next` is every setting as it is now; `change` is the fields this save named, which may equal their
   * current values. A port that keeps fields apart writes only the ones in `change`.
   */
  write(next: Required<Settings>, change: Partial<Settings>): void;
}

export const DEFAULT_SETTINGS: Required<Settings> = {
  leftPanelCollapsed: false,
  rightPanelCollapsed: false,
  showStatusBar: true,
  sidebarWidth: 'standard',
  statusBarDensity: 'comfortable',
  toolbarButtonSize: 36,
  nodeTextScale: 1,
};

const SIDEBAR_WIDTHS = ['narrow', 'standard', 'wide'];
const DENSITIES = ['compact', 'comfortable', 'expanded'];

const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const positive = (v: unknown, d: number): number => (typeof v === 'number' && v > 0 ? v : d);

/** Each field that is missing or fails its rule takes its default. */
export function resolveSettings(raw: Settings): Required<Settings> {
  const d = DEFAULT_SETTINGS;
  return {
    leftPanelCollapsed: bool(raw.leftPanelCollapsed, d.leftPanelCollapsed),
    rightPanelCollapsed: bool(raw.rightPanelCollapsed, d.rightPanelCollapsed),
    showStatusBar: bool(raw.showStatusBar, d.showStatusBar),
    sidebarWidth: SIDEBAR_WIDTHS.includes(raw.sidebarWidth as string) ? raw.sidebarWidth! : d.sidebarWidth,
    statusBarDensity: DENSITIES.includes(raw.statusBarDensity as string) ? raw.statusBarDensity! : d.statusBarDensity,
    toolbarButtonSize: positive(raw.toolbarButtonSize, d.toolbarButtonSize),
    nodeTextScale: positive(raw.nodeTextScale, d.nodeTextScale),
  };
}

/** A port that keeps its settings in memory and tells `onWrite` about each save. */
export function memorySettings(seed: Settings = {}, onWrite?: (next: Required<Settings>) => void): SettingsPort {
  let held: Settings = seed;
  return {
    read: () => held,
    write: (next) => {
      held = next;
      onWrite?.(next);
    },
  };
}

let port: SettingsPort = memorySettings();
let current: Required<Settings> = DEFAULT_SETTINGS;

/** For installSettings: makes `next` the page's port, with the settings it resolved. */
export function setSettingsPort(next: SettingsPort, resolved: Required<Settings>): void {
  port = next;
  current = resolved;
}

export function currentSettings(): Required<Settings> {
  return current;
}

/** Saves the named fields, and hands the port every setting as it is now. */
export function saveSettings(change: Partial<Settings>): void {
  current = { ...current, ...change };
  port.write(current, change);
}
