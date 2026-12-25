// A box's look: the colours derived from a host's theme, and the layout sizing, both on the box's own element.
import { applyLayoutSizing, applyTokens } from '@/core/theme/applyTheme';
import { derivePalette, type DerivedPalette } from '@/core/theme/derive';
import { useThemeStore } from '@/store/themeStore';
import type { Theme } from './contract';

/**
 * Puts the colours derived from `theme` (light, built in, when none) on `el`. Returns what was derived, so the caller can
 * report what the theme got wrong. The font size is the wall's.
 */
export function applyEmbedTheme(el: HTMLElement, theme: Theme | undefined): DerivedPalette {
  const given = theme ?? { mode: 'light' };
  const derived = derivePalette(given);
  applyTokens(el, derived.tokens, given.mode);
  return derived;
}

/** Puts the layout sizing on `el` now, and again each time it changes. Returns the stop. */
export function followLayoutSizing(el: HTMLElement): () => void {
  applyLayoutSizing(el, useThemeStore.getState());
  return useThemeStore.subscribe((s, prev) => {
    if (s.toolbarButtonSize !== prev.toolbarButtonSize || s.nodeTextScale !== prev.nodeTextScale) applyLayoutSizing(el, s);
  });
}
