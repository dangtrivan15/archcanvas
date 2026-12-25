import type { ThemePalette, ThemeTokens } from './types';

type Mode = 'light' | 'dark' | 'system';

/**
 * Convert a uiScale percentage (80–150) to a root font-size string.
 * Formula: (scale / 100) × 16px (browser default).
 * 100 → 16px, 80 → 12.8px, 150 → 24px.
 *
 * Defensively clamps to [80, 150] even though the store also clamps,
 * so callers don't need to worry about out-of-range values.
 */
export function uiScaleToFontSize(scale: number): string {
  const clamped = Math.min(150, Math.max(80, scale));
  return `${(clamped / 100) * 16}px`;
}

/**
 * Convert camelCase token name to kebab-case CSS custom property suffix.
 * e.g. 'cardForeground' → 'card-foreground'
 */
export function camelToKebab(s: string): string {
  return s.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase());
}

/**
 * Resolve 'system' mode to 'light' or 'dark' based on prefers-color-scheme.
 */
export function resolveMode(mode: Mode): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/**
 * Put `tokens` on `el` as its `--color-*` variables, with `mode` as its `data-mode` and `color-scheme`.
 */
export function applyTokens(el: HTMLElement, tokens: ThemeTokens, mode: 'light' | 'dark'): void {
  el.dataset.mode = mode;
  el.style.colorScheme = mode;

  for (const [key, value] of Object.entries(tokens)) {
    el.style.setProperty(`--color-${camelToKebab(key)}`, value);
  }
}

/**
 * Apply palette tokens and UI scale on `el`.
 */
export function applyTheme(el: HTMLElement, palette: ThemePalette, resolvedMode: 'light' | 'dark', uiScale: number): void {
  applyTokens(el, resolvedMode === 'dark' ? palette.dark : palette.light, resolvedMode);
  el.style.fontSize = uiScaleToFontSize(uiScale);
}

/**
 * Subscribe to OS dark/light mode changes. Returns unsubscribe function.
 */
export function subscribeToSystemMode(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}

/**
 * Apply layout sizing to CSS custom properties on `el`.
 * Reads toolbarButtonSize and nodeTextScale from the provided state,
 * NOT from a profile definition -- so manual tweaks are always respected.
 */
export function applyLayoutSizing(el: HTMLElement, state: { toolbarButtonSize: number; nodeTextScale: number }): void {
  el.style.setProperty('--toolbar-button-size', `${state.toolbarButtonSize}px`);
  el.style.setProperty('--node-text-scale', String(state.nodeTextScale));
}
