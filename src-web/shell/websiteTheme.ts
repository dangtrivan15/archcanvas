// The website's theme: loaded from localStorage, applied to <html>, saved as it changes. Started by main.tsx
// before the first render; importing the theme store does none of this.
import { findPalette } from '@/core/theme/palettes';
import { applyTheme, applyLayoutSizing, resolveMode, subscribeToSystemMode } from '@/core/theme/applyTheme';
import type { StatusBarDensity } from '@/core/theme/layoutProfiles';
import { THEME_DEFAULTS, clampScale, useThemeStore, type Mode } from '@/store/themeStore';

export const THEME_STORAGE_KEY = 'archcanvas:theme';

interface StoredTheme {
  palette: string;
  mode: Mode;
  uiScale: number;
  statusBarDensity: StatusBarDensity;
  toolbarButtonSize: number;
  nodeTextScale: number;
}

/** The saved theme, with a default for each field that is missing or invalid. */
export function readStoredTheme(storage: Storage): StoredTheme {
  const defaults = THEME_DEFAULTS;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw);

    // Legacy migration: textSize → uiScale
    // Map each old size to its closest uiScale so users see minimal visual change.
    // Old sizes: small=13px, medium=15px, large=17px; formula: (px/16)*100
    const LEGACY_TEXT_SIZE_MAP: Record<string, number> = { small: 80, medium: 95, large: 105 };
    let uiScale = defaults.uiScale;
    if (typeof parsed.uiScale === 'number') {
      uiScale = clampScale(parsed.uiScale);
    } else if (typeof parsed.textSize === 'string') {
      uiScale = LEGACY_TEXT_SIZE_MAP[parsed.textSize] ?? 100;
    }

    return {
      palette: typeof parsed.palette === 'string' ? parsed.palette : defaults.palette,
      mode: ['light', 'dark', 'system'].includes(parsed.mode) ? parsed.mode : defaults.mode,
      uiScale,
      statusBarDensity: ['compact', 'comfortable', 'expanded'].includes(parsed.statusBarDensity) ? parsed.statusBarDensity : defaults.statusBarDensity,
      toolbarButtonSize: typeof parsed.toolbarButtonSize === 'number' && parsed.toolbarButtonSize > 0
        ? parsed.toolbarButtonSize
        : defaults.toolbarButtonSize,
      nodeTextScale: typeof parsed.nodeTextScale === 'number' && parsed.nodeTextScale > 0
        ? parsed.nodeTextScale
        : defaults.nodeTextScale,
    };
  } catch {
    return { ...defaults };
  }
}

function persist(state: StoredTheme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({
      palette: state.palette,
      mode: state.mode,
      uiScale: state.uiScale,
      statusBarDensity: state.statusBarDensity,
      toolbarButtonSize: state.toolbarButtonSize,
      nodeTextScale: state.nodeTextScale,
    }));
  } catch {
    // localStorage full or unavailable — ignore
  }
}

function applyToPage(state: StoredTheme): void {
  const el = document.documentElement;
  applyTheme(el, findPalette(state.palette), resolveMode(state.mode), state.uiScale);
  applyLayoutSizing(el, state);
}

/** Loads the saved theme, puts it on <html>, and keeps <html> and storage following the store. Returns the stop. */
export function startWebsiteTheme(): () => void {
  // Loading writes nothing back, so a legacy saved value stays as it is until the user changes something.
  useThemeStore.setState(readStoredTheme(localStorage));
  applyToPage(useThemeStore.getState());

  let systemUnsub: (() => void) | null = null;
  const followSystemMode = () => {
    systemUnsub?.();
    systemUnsub = null;
    if (useThemeStore.getState().mode === 'system') {
      systemUnsub = subscribeToSystemMode(() => applyToPage(useThemeStore.getState()));
    }
  };
  followSystemMode();

  const unsubscribe = useThemeStore.subscribe((s, prev) => {
    if (
      s.palette !== prev.palette || s.mode !== prev.mode || s.uiScale !== prev.uiScale ||
      s.toolbarButtonSize !== prev.toolbarButtonSize || s.nodeTextScale !== prev.nodeTextScale
    ) {
      applyToPage(s);
    }
    // Every setter saves, even when it sets the value already there, as the website always has.
    persist(s);
    if (s.mode !== prev.mode) followSystemMode();
  });

  return () => {
    unsubscribe();
    systemUnsub?.();
    systemUnsub = null;
  };
}
