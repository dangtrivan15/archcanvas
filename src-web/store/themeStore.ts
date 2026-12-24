import { create } from 'zustand';
import { resolveMode } from '@/core/theme/applyTheme';
import { LAYOUT_PROFILES, type LayoutProfileId, type StatusBarDensity } from '@/core/theme/layoutProfiles';
import { useUiStore } from '@/store/uiStore';
import { saveSettings } from '@/settings/port';

export type Mode = 'light' | 'dark' | 'system';

/** Clamp uiScale to valid range [80, 150]. */
export function clampScale(value: number): number {
  return Math.min(150, Math.max(80, value));
}

interface ThemeFields {
  palette: string;
  mode: Mode;
  uiScale: number;
  statusBarDensity: StatusBarDensity;
  toolbarButtonSize: number;
  nodeTextScale: number;
}

export const THEME_DEFAULTS: ThemeFields = {
  palette: 'rose-pine',
  mode: 'light',
  uiScale: 100,
  statusBarDensity: 'comfortable',
  toolbarButtonSize: 36,
  nodeTextScale: 1,
};

interface ThemeState extends ThemeFields {
  setPalette: (palette: string) => void;
  setMode: (mode: Mode) => void;
  setUiScale: (uiScale: number) => void;
  setStatusBarDensity: (density: StatusBarDensity) => void;
  applyLayoutProfile: (profileId: LayoutProfileId) => void;
  getResolvedMode: () => 'light' | 'dark';
}

/**
 * The theme's state alone. Whoever hosts the app decides where it is stored and which element it is
 * applied to (the website does both in shell/websiteTheme).
 */
export const useThemeStore = create<ThemeState>((set, get) => ({
  ...THEME_DEFAULTS,

  setPalette: (palette) => set({ palette }),

  setMode: (mode) => set({ mode }),

  setUiScale: (uiScale) => set({ uiScale: clampScale(uiScale) }),

  setStatusBarDensity: (statusBarDensity) => {
    set({ statusBarDensity });
    saveSettings({ statusBarDensity });
  },

  applyLayoutProfile: (profileId) => {
    const profile = LAYOUT_PROFILES[profileId];
    set({
      uiScale: profile.uiScale,
      statusBarDensity: profile.statusBarDensity,
      toolbarButtonSize: profile.toolbarButtonSize,
      nodeTextScale: profile.nodeTextScale,
    });
    // Cross-store: update sidebar width
    useUiStore.getState().setSidebarWidthPreset(profile.sidebarWidthPreset);
    saveSettings({
      statusBarDensity: profile.statusBarDensity,
      toolbarButtonSize: profile.toolbarButtonSize,
      nodeTextScale: profile.nodeTextScale,
    });
  },

  getResolvedMode: () => resolveMode(get().mode),
}));
