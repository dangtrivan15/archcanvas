/**
 * Shared motion constants — durations, easing curves, spring configs, and
 * presets used across the UI. In short: no motion on keyboard actions or
 * constantly used surfaces, menus and tooltips appear instantly, dialogs and
 * system-raised notices enter with `ease.out`, and only transform/opacity animate.
 *
 * This module is pure TypeScript (no React imports) so it can be consumed
 * by any layer without pulling in runtime dependencies.
 */

import type { Transition } from 'motion/react';

// ---------------------------------------------------------------------------
// Durations (seconds)
// ---------------------------------------------------------------------------

export const duration = {
  /** Exits and anything that should get out of the way */
  fast: 0.12,
  /** Small elements: chips, list items, check marks */
  normal: 0.15,
  /** Larger surfaces entering: dialogs, expanding rows */
  moderate: 0.2,
} as const;

// ---------------------------------------------------------------------------
// Easing curves — keep in sync with --ease-out / --ease-in-out in
// src-web/index.css (a unit test checks they match).
// ---------------------------------------------------------------------------

export const ease = {
  /** Enter / exit: strong ease-out — starts fast, settles gently */
  out: [0.23, 1, 0.32, 1],
  /** On-screen movement / morph: sliding indicators, rotating chevrons */
  inOut: [0.77, 0, 0.175, 1],
} as const;

// ---------------------------------------------------------------------------
// Spring presets
// ---------------------------------------------------------------------------

export const spring = {
  /** Sliding indicators (layoutId) — settles in ~250 ms with no overshoot */
  snappy: { type: 'spring', duration: 0.25, bounce: 0 },
} as const;

// ---------------------------------------------------------------------------
// Reduced motion (rule R6): drop movement, keep short fades on dialogs and
// banners, make canvas viewport tweens instant.
// ---------------------------------------------------------------------------

/** The fade every reduced-motion branch uses: opacity only, 150 ms. */
export const reducedFade = { duration: duration.normal, ease: ease.out } as const;

/**
 * True when the OS asks for reduced motion. For code outside React
 * components (viewport tweens, event handlers); components use Motion's
 * `useReducedMotion()` hook instead.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Duration (ms) for a ReactFlow viewport tween: 0 under reduced motion. */
export function viewportDuration(ms: number): number {
  return prefersReducedMotion() ? 0 : ms;
}

// ---------------------------------------------------------------------------
// Entrance presets (used with <motion.div {...entrance.fadeUp}>) when
// reduced motion is NOT active.
// ---------------------------------------------------------------------------

export const entrance = {
  /** Opacity 0 → 1 + y offset 8 → 0 */
  fadeUp: {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: duration.moderate, ease: ease.out },
  },
} as const;

// ---------------------------------------------------------------------------
// Modals — Dialog, AlertDialog and CreateSubsystemDialog share one timing
// (rule R3): enter 200 ms, exit 150 ms, both strong ease-out; the content
// scales from 0.95, the overlay only fades.
// ---------------------------------------------------------------------------

export const modalTransition = {
  enter: { duration: duration.moderate, ease: ease.out },
  exit: { duration: duration.normal, ease: ease.out },
} as const;

/**
 * Props for a modal's overlay and content `motion.div`s:
 *
 *   const m = modalMotion(useReducedMotion());
 *   <motion.div {...m.overlay} className="…" />
 *   <motion.div {...m.content} className="…">…</motion.div>
 *
 * With reduced motion (R6) both parts only fade, over 150 ms, and the
 * content does not scale.
 */
export function modalMotion(prefersReduced: boolean | null) {
  if (prefersReduced) {
    return {
      overlay: {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: reducedFade },
        exit: { opacity: 0, transition: reducedFade },
      },
      content: {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: reducedFade },
        exit: { opacity: 0, transition: reducedFade },
      },
    };
  }
  return {
    overlay: {
      initial: { opacity: 0 },
      animate: { opacity: 1, transition: modalTransition.enter },
      exit: { opacity: 0, transition: modalTransition.exit },
    },
    content: {
      initial: { opacity: 0, scale: 0.95 },
      animate: { opacity: 1, scale: 1, transition: modalTransition.enter },
      exit: { opacity: 0, scale: 0.95, transition: modalTransition.exit },
    },
  };
}

// ---------------------------------------------------------------------------
// Helper: conditionally return entrance props or static values when the
// user prefers reduced motion.
// ---------------------------------------------------------------------------

/**
 * Returns animation props suitable for spreading onto a `<motion.*>`
 * component. With reduced motion (rule R6) movement is dropped: if the
 * preset fades, only the fade is kept (150 ms); otherwise the element
 * appears without animation.
 *
 * Usage:
 * ```tsx
 * const prefersReduced = useReducedMotion();
 * <motion.div {...withReducedMotion(prefersReduced, entrance.fadeUp)} />
 * ```
 */
export function withReducedMotion<
  I extends Record<string, number>,
  A extends Record<string, number>,
>(
  prefersReduced: boolean | null,
  preset: {
    readonly initial: I;
    readonly animate: A;
    readonly transition: Transition;
    readonly exit?: Record<string, number>;
  },
):
  | { initial: I; animate: A; transition: Transition; exit?: Record<string, number> }
  | { initial: { opacity: number }; animate: { opacity: number }; exit: { opacity: number } | undefined; transition: Transition }
  | { initial: false; animate: A; exit: undefined; transition: { duration: 0 } } {
  if (!prefersReduced) return preset;
  if ('opacity' in preset.initial) {
    return {
      initial: { opacity: preset.initial.opacity },
      animate: { opacity: preset.animate.opacity ?? 1 },
      exit: preset.exit && 'opacity' in preset.exit ? { opacity: preset.exit.opacity } : undefined,
      transition: reducedFade,
    };
  }
  return {
    initial: false as const,
    animate: preset.animate,
    exit: undefined,
    transition: { duration: 0 },
  };
}

// ---------------------------------------------------------------------------
// Pop-in: a small icon or badge that appears in place (selection check,
// copy → check). Rule R3; never scale(0).
// ---------------------------------------------------------------------------

/**
 * Props for a small in-place `motion.*` element inside
 * `<AnimatePresence initial={false}>`. Reduced motion keeps the fade and
 * drops the scale.
 */
export function popIn(prefersReduced: boolean | null) {
  if (prefersReduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: duration.normal, ease: ease.out },
    };
  }
  return {
    initial: { opacity: 0, scale: 0.9 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.9, transition: { duration: duration.fast, ease: ease.out } },
    transition: { duration: duration.normal, ease: ease.out },
  };
}
