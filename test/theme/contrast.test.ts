import { describe, it, expect } from 'vitest';
import type { ThemeTokens } from '@/core/theme/types';
import { palettes } from '@/core/theme/palettes';

// Guard for palette edits: every text pair the UI relies on must meet WCAG AA
// (4.5:1), and status dots, control boundaries and focus indicators must meet
// the non-text minimum (3:1).

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
}

function toLinear(c: number): number {
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** `fg` drawn at `alpha` opacity over `bg` (e.g. Tailwind's `bg-destructive/10`). */
function composite(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return fg.map((c, i) => c * alpha + bg[i] * (1 - alpha)) as Rgb;
}

/**
 * A colour the browser computes with `color-mix()` (or paints by compositing),
 * stored at 8 bits per channel. Rounding matters for pairs that sit close to
 * the threshold.
 */
function composite8(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return composite(fg, alpha, bg).map((c) => Math.round(c * 255) / 255) as Rgb;
}

const TEXT = 4.5;
const NON_TEXT = 3;

interface Pair {
  name: string;
  min: number;
  fg: (t: ThemeTokens) => Rgb;
  bg: (t: ThemeTokens) => Rgb;
}

const token = (key: keyof ThemeTokens) => (t: ThemeTokens) => hexToRgb(t[key]);
const tint =
  (key: keyof ThemeTokens, alpha: number, surface: (t: ThemeTokens) => Rgb = token('background')) =>
  (t: ThemeTokens) =>
    composite(hexToRgb(t[key]), alpha, surface(t));

/**
 * `key` darkened by `amount` of black, as `color-mix(in srgb, <key>, black <amount>)` computes it.
 * `--color-primary-hover` in src-web/index.css is `shade('primary', 0.1)`.
 */
const shade = (key: keyof ThemeTokens, amount: number) => (t: ThemeTokens) =>
  composite8([0, 0, 0], amount, hexToRgb(t[key]));

const PAIRS: Pair[] = [
  { name: 'muted-foreground on background', min: TEXT, fg: token('mutedForeground'), bg: token('background') },
  { name: 'muted-foreground on card', min: TEXT, fg: token('mutedForeground'), bg: token('card') },
  { name: 'muted-foreground on popover', min: TEXT, fg: token('mutedForeground'), bg: token('popover') },
  { name: 'primary (link text) on background', min: TEXT, fg: token('primary'), bg: token('background') },
  { name: 'primary on card (outline "Install" badge)', min: TEXT, fg: token('primary'), bg: token('card') },
  { name: 'primary-foreground on primary (button)', min: TEXT, fg: token('primaryForeground'), bg: token('primary') },
  { name: 'destructive (error text) on background', min: TEXT, fg: token('destructive'), bg: token('background') },
  { name: 'destructive on popover', min: TEXT, fg: token('destructive'), bg: token('popover') },
  { name: 'destructive-foreground on destructive (button)', min: TEXT, fg: token('destructiveForeground'), bg: token('destructive') },
  { name: 'destructive on destructive/10 chip', min: TEXT, fg: token('destructive'), bg: tint('destructive', 0.1) },
  { name: 'warning-foreground on warning (chip)', min: TEXT, fg: token('warningForeground'), bg: token('warning') },
  { name: 'warning-foreground on background', min: TEXT, fg: token('warningForeground'), bg: token('background') },
  { name: 'success-foreground on success (chip)', min: TEXT, fg: token('successForeground'), bg: token('success') },
  { name: 'success-foreground on popover', min: TEXT, fg: token('successForeground'), bg: token('popover') },
  { name: 'info-foreground on info (chip)', min: TEXT, fg: token('infoForeground'), bg: token('info') },
  { name: 'accent-foreground on accent (tag)', min: TEXT, fg: token('accentForeground'), bg: token('accent') },
  { name: 'foreground on destructive/10 banner', min: TEXT, fg: token('foreground'), bg: tint('destructive', 0.1) },
  { name: 'foreground on warning banner', min: TEXT, fg: token('foreground'), bg: token('warning') },
  { name: 'foreground on info banner', min: TEXT, fg: token('foreground'), bg: token('info') },
  { name: 'foreground on success banner', min: TEXT, fg: token('foreground'), bg: token('success') },
  { name: 'destructive on destructive/10 over popover (menu danger hover)', min: TEXT, fg: token('destructive'), bg: tint('destructive', 0.1, token('popover')) },
  { name: 'destructive-foreground on destructive/90 (button hover)', min: TEXT, fg: token('destructiveForeground'), bg: tint('destructive', 0.9) },
  { name: 'destructive-foreground on destructive/90 over card (button hover in a dialog)', min: TEXT, fg: token('destructiveForeground'), bg: tint('destructive', 0.9, token('card')) },
  { name: 'card-foreground on destructive/5 (error row)', min: TEXT, fg: token('cardForeground'), bg: tint('destructive', 0.05) },
  { name: 'muted-foreground on destructive/5 (error row)', min: TEXT, fg: token('mutedForeground'), bg: tint('destructive', 0.05) },
  { name: 'warning-foreground on card (dialog text)', min: TEXT, fg: token('warningForeground'), bg: token('card') },
  { name: 'warning-foreground on popover (diff tooltip)', min: TEXT, fg: token('warningForeground'), bg: token('popover') },
  { name: 'popover-foreground on popover (diff tooltip)', min: TEXT, fg: token('popoverForeground'), bg: token('popover') },
  { name: 'primary on accent/30 (row hover)', min: TEXT, fg: token('primary'), bg: tint('accent', 0.3) },
  { name: 'warning-foreground on accent/30 (row hover)', min: TEXT, fg: token('warningForeground'), bg: tint('accent', 0.3) },
  { name: 'foreground on foreground/10 over destructive/10 banner (button hover)', min: TEXT, fg: token('foreground'), bg: tint('foreground', 0.1, tint('destructive', 0.1)) },
  { name: 'foreground on foreground/10 over warning banner (button hover)', min: TEXT, fg: token('foreground'), bg: tint('foreground', 0.1, token('warning')) },
  { name: 'foreground on foreground/10 over info banner (button hover)', min: TEXT, fg: token('foreground'), bg: tint('foreground', 0.1, token('info')) },
  { name: 'foreground on foreground/10 over success banner (button hover)', min: TEXT, fg: token('foreground'), bg: tint('foreground', 0.1, token('success')) },
  { name: 'muted-foreground on muted (chips, tags, tab list, entity pills)', min: TEXT, fg: token('mutedForeground'), bg: token('muted') },
  { name: 'muted-foreground on accent (key hint on an accent button)', min: TEXT, fg: token('mutedForeground'), bg: token('accent') },
  { name: 'muted-foreground on accent/80 (that button hovered)', min: TEXT, fg: token('mutedForeground'), bg: tint('accent', 0.8) },
  { name: 'primary-foreground on primary-hover (button hover)', min: TEXT, fg: token('primaryForeground'), bg: shade('primary', 0.1) },
  { name: 'input (control border) against background', min: NON_TEXT, fg: token('input'), bg: token('background') },
  { name: 'input (control border) against card', min: NON_TEXT, fg: token('input'), bg: token('card') },
  { name: 'input (control border) against popover', min: NON_TEXT, fg: token('input'), bg: token('popover') },
  { name: 'ring (focus outline) against background', min: NON_TEXT, fg: token('ring'), bg: token('background') },
  { name: 'ring (focus outline) against card', min: NON_TEXT, fg: token('ring'), bg: token('card') },
  { name: 'ring (focus outline) against popover', min: NON_TEXT, fg: token('ring'), bg: token('popover') },
  { name: 'check mark (primary-foreground) on indicator (= ring)', min: NON_TEXT, fg: token('primaryForeground'), bg: token('ring') },
  { name: 'success-foreground dot on background', min: NON_TEXT, fg: token('successForeground'), bg: token('background') },
  { name: 'warning-foreground dot on background', min: NON_TEXT, fg: token('warningForeground'), bg: token('background') },
  { name: 'destructive dot on background', min: NON_TEXT, fg: token('destructive'), bg: token('background') },
  { name: 'muted-foreground dot on background', min: NON_TEXT, fg: token('mutedForeground'), bg: token('background') },
];

// Canvas: every text pair on a node (decision 1A, extended to the canvas).
// A node's text sits on its fill, so each text colour is checked on every fill
// a node can have. A selected node drops its namespace tint, so its fill is
// `nodeBg`. Per-instance colours are the user's own choice and aren't covered.
const NAMESPACES = ['Compute', 'Data', 'Messaging', 'Network', 'Client', 'Integration', 'Security', 'Observability', 'Ai'] as const;

interface Fill {
  name: string;
  rgb: (t: ThemeTokens) => Rgb;
}

const NODE_FILLS: Fill[] = [
  { name: 'node fill', rgb: token('nodeBg') },
  { name: 'reference node fill', rgb: token('nodeRefBg') },
  // nodeShapes.css: .node-shape-container, ref-bg at 70% over the canvas
  { name: 'container fill', rgb: (t) => composite8(hexToRgb(t.nodeRefBg), 0.7, hexToRgb(t.background)) },
  { name: 'unknown-type fill', rgb: token('warning') },
  { name: 'diff-added fill', rgb: token('diffAddedBg') },
  { name: 'diff-modified fill', rgb: token('diffModifiedBg') },
  // nodeShapes.css: .arch-node.diff-removed fades its fill 65% toward the canvas
  { name: 'diff-removed fill (faded)', rgb: (t) => composite8(hexToRgb(t.diffRemovedBg), 0.65, hexToRgb(t.background)) },
  ...NAMESPACES.map((ns) => ({ name: `${ns.toLowerCase()} namespace fill`, rgb: token(`ns${ns}Bg`) })),
];

/** `.arch-node-badge`: muted-foreground at 15% over the node fill. */
const badgeOn = (fill: Fill) => (t: ThemeTokens) => composite8(hexToRgb(t.mutedForeground), 0.15, fill.rgb(t));

const CANVAS_PAIRS: Pair[] = [
  ...NODE_FILLS.flatMap((fill): Pair[] => [
    { name: `foreground (node name) on ${fill.name}`, min: TEXT, fg: token('foreground'), bg: fill.rgb },
    { name: `muted-foreground (type label, child summary, "…" mark) on ${fill.name}`, min: TEXT, fg: token('mutedForeground'), bg: fill.rgb },
    { name: `foreground (badge count) on the badge over ${fill.name}`, min: TEXT, fg: token('foreground'), bg: badgeOn(fill) },
    { name: `muted-foreground badge icon on the badge over ${fill.name}`, min: NON_TEXT, fg: token('mutedForeground'), bg: badgeOn(fill) },
  ]),
  { name: 'success-foreground on diff-added badge ("+ Added")', min: TEXT, fg: token('successForeground'), bg: token('diffAddedBg') },
  { name: 'warning-foreground on diff-modified badge ("~ Modified")', min: TEXT, fg: token('warningForeground'), bg: token('diffModifiedBg') },
  { name: 'destructive on diff-removed badge ("− Removed")', min: TEXT, fg: token('destructive'), bg: token('diffRemovedBg') },
  { name: 'selected outline against the canvas', min: NON_TEXT, fg: token('nodeSelectedBorder'), bg: token('background') },
  { name: 'selected outline against the selected node fill', min: NON_TEXT, fg: token('nodeSelectedBorder'), bg: token('nodeBg') },
  { name: 'frame-strong (trust boundary line) against the canvas', min: NON_TEXT, fg: token('frameStrong'), bg: token('background') },
  { name: 'frame-label (zone name) on the canvas', min: TEXT, fg: token('frameLabel'), bg: token('background') },
];

describe('contrast helpers', () => {
  it('black on white is 21:1', () => {
    expect(contrast(hexToRgb('#000000'), hexToRgb('#ffffff'))).toBeCloseTo(21, 5);
  });

  it('a colour on itself is 1:1', () => {
    expect(contrast(hexToRgb('#907aa9'), hexToRgb('#907aa9'))).toBeCloseTo(1, 5);
  });

  it('rounds a computed colour to 8 bits per channel', () => {
    const [r, g, b] = composite8([1, 0, 0], 0.5, [1, 1, 1]);
    expect(r).toBe(1);
    expect(g).toBe(128 / 255);
    expect(b).toBe(128 / 255);
  });

  it('shades toward black like color-mix in srgb', () => {
    const [r, g, b] = shade('primary', 0.1)({ primary: '#ffffff' } as ThemeTokens);
    expect(r).toBe(230 / 255);
    expect(g).toBe(230 / 255);
    expect(b).toBe(230 / 255);
  });

  it('composites per channel', () => {
    const [r, g, b] = composite([1, 0, 0], 0.1, [1, 1, 1]);
    expect(r).toBeCloseTo(1, 10);
    expect(g).toBeCloseTo(0.9, 10);
    expect(b).toBeCloseTo(0.9, 10);
  });
});

describe('palette contrast (WCAG 2)', () => {
  for (const palette of palettes) {
    for (const mode of ['light', 'dark'] as const) {
      const tokens = palette[mode];
      for (const pair of PAIRS) {
        it(`${palette.name} ${mode}: ${pair.name} ≥ ${pair.min}`, () => {
          expect(contrast(pair.fg(tokens), pair.bg(tokens))).toBeGreaterThanOrEqual(pair.min);
        });
      }
    }
  }
});

describe('canvas contrast (WCAG 2)', () => {
  for (const palette of palettes) {
    for (const mode of ['light', 'dark'] as const) {
      const tokens = palette[mode];
      for (const pair of CANVAS_PAIRS) {
        it(`${palette.name} ${mode}: ${pair.name} ≥ ${pair.min}`, () => {
          expect(contrast(pair.fg(tokens), pair.bg(tokens))).toBeGreaterThanOrEqual(pair.min);
        });
      }
    }
  }
});

// zoneFrame.css: the thin line is decorative (no WCAG floor), but it must still be seen and stay fainter than the heavy one.
const FAINT_MIN = 1.5;
describe('frame lines', () => {
  for (const palette of palettes) for (const mode of ['light', 'dark'] as const) {
    const t = palette[mode];
    it(`${palette.name} ${mode}: the thin line is seen (≥ ${FAINT_MIN}) and fainter than the heavy line`, () => {
      const faint = contrast(hexToRgb(t.frameFaint), hexToRgb(t.background));
      expect(faint).toBeGreaterThanOrEqual(FAINT_MIN);
      expect(faint).toBeLessThan(contrast(hexToRgb(t.frameStrong), hexToRgb(t.background)));
    });
  }
});
