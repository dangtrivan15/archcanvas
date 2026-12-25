// A box's look: the colours derived from a host's theme, and the layout sizing, both on the box's own element.
import { applyLayoutSizing, applyTokens } from '@/core/theme/applyTheme';
import { derivePalette, type DerivedPalette } from '@/core/theme/derive';
import { useThemeStore } from '@/store/themeStore';
import type { Theme } from './contract';

/** What was derived from a host's theme, and what its `mode` got wrong. */
export interface AppliedTheme extends DerivedPalette {
  /** The message for a `theme.mode` that is neither 'light' nor 'dark', read as 'light'. Absent when the mode is one. */
  badMode?: string;
}

/** A value a host handed as `theme.mode`, as a message shows it. */
const shown = (mode: unknown) => (typeof mode === 'string' ? JSON.stringify(mode) : mode === null ? 'null' : typeof mode);

/**
 * Puts the colours derived from `theme` (light, built in, when none) on `el`. Any mode but 'dark' is read as 'light'.
 * Returns what was derived, so the caller can report what the theme got wrong. The font size is the wall's.
 */
export function applyEmbedTheme(el: HTMLElement, theme: Theme | undefined): AppliedTheme {
  const given = theme ?? { mode: 'light' };
  const mode = given.mode === 'dark' ? 'dark' : 'light';
  const derived = derivePalette({ ...given, mode });
  applyTokens(el, derived.tokens, mode);
  if (given.mode === mode) return derived;
  return { ...derived, badMode: `theme.mode must be "light" or "dark", not ${shown(given.mode)}; using "light".` };
}

/** Puts the layout sizing on `el` now, and again each time it changes. Returns the stop. */
export function followLayoutSizing(el: HTMLElement): () => void {
  applyLayoutSizing(el, useThemeStore.getState());
  return useThemeStore.subscribe((s, prev) => {
    if (s.toolbarButtonSize !== prev.toolbarButtonSize || s.nodeTextScale !== prev.nodeTextScale) applyLayoutSizing(el, s);
  });
}
