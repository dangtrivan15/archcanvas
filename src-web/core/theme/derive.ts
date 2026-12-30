// The embed's theme: every ThemeTokens colour, derived from the palette a host hands in.
// Pure: it never warns or touches the DOM; the component reports `bad` and `lowContrast`.
import type { Namespace, Palette, Theme } from '@/embed/contract';
import { contrast, formatColour, mix, mixSrgb, parseColour, toOklab, type Rgba } from './colour';
import { archcanvas } from './palettes/archcanvas';
import type { ThemePalette, ThemeTokens } from './types';

type Mode = Theme['mode'];
type Token = keyof ThemeTokens;

export interface DerivedPalette {
  tokens: ThemeTokens;
  /** Input fields that aren't a colour ArchCanvas reads, as `'border'` or `'namespaces.data'`. */
  bad: string[];
  /**
   * Pairs of given colours below their contrast target, as `'mutedForeground on background'`. A translucent surface
   * is checked as it shows, laid over the background.
   */
  lowContrast: string[];
}

const UI_FIELDS = [
  'background', 'foreground', 'card', 'cardForeground', 'popover', 'popoverForeground', 'muted', 'mutedForeground',
  'border', 'input', 'ring', 'primary', 'primaryForeground', 'secondary', 'secondaryForeground', 'accent',
  'accentForeground', 'destructive', 'destructiveForeground',
] as const satisfies readonly (Token & keyof Palette)[];
type UiField = (typeof UI_FIELDS)[number];

const STATUS = ['success', 'warning', 'info'] as const;
type Status = (typeof STATUS)[number];

/** Each namespace and its token prefix. */
const NS: { [N in Namespace]: Capitalize<N> } = {
  compute: 'Compute', data: 'Data', messaging: 'Messaging', network: 'Network', client: 'Client',
  integration: 'Integration', security: 'Security', observability: 'Observability', ai: 'Ai',
};
const NAMESPACES = Object.keys(NS) as Namespace[];

/** Every input field, filled. */
type PaletteInputs = Required<Omit<Palette, 'namespaces'>> & { namespaces: Record<Namespace, string> };

/** A built-in palette's inputs: its 19 UI colours, its status borders as hues, its namespace borders as hues. */
export function builtinInputs(palette: ThemePalette, mode: Mode): PaletteInputs {
  const t = palette[mode];
  const ui = Object.fromEntries(UI_FIELDS.map((f) => [f, t[f]])) as Record<UiField, string>;
  const namespaces = Object.fromEntries(NAMESPACES.map((n) => [n, t[`ns${NS[n]}Border`]])) as Record<Namespace, string>;
  return { ...ui, success: t.successBorder, warning: t.warningBorder, info: t.infoBorder, namespaces };
}

// ── Contrast ─────────────────────────────────────────────────────────────

const TEXT = 4.5;
const NON_TEXT = 3;
const NODE_BORDER = 1.5;

/**
 * The pairs of given colours that test/theme/contrast.test.ts checks. A pair it checks at both
 * 4.5 and 3 is listed once, at 4.5.
 */
const GIVEN_PAIRS: [UiField, UiField, number][] = [
  ['mutedForeground', 'background', TEXT], ['mutedForeground', 'card', TEXT], ['mutedForeground', 'popover', TEXT],
  ['mutedForeground', 'muted', TEXT], ['mutedForeground', 'accent', TEXT],
  ['primary', 'background', TEXT], ['primary', 'card', TEXT], ['primaryForeground', 'primary', TEXT],
  ['destructive', 'background', TEXT], ['destructive', 'popover', TEXT], ['destructiveForeground', 'destructive', TEXT],
  ['accentForeground', 'accent', TEXT], ['popoverForeground', 'popover', TEXT],
  ['input', 'background', NON_TEXT], ['input', 'card', NON_TEXT], ['input', 'popover', NON_TEXT],
  ['ring', 'background', NON_TEXT], ['ring', 'card', NON_TEXT], ['ring', 'popover', NON_TEXT],
  ['primaryForeground', 'ring', NON_TEXT],
];

/** A given text drawn on a computed fill: its target, and the surface it sits on, from the fill. */
interface TextOn { text: Rgba; min: number; on: (fill: Rgba) => Rgba }

/**
 * `fg` painted at `alpha` over `bg`, as an opacity utility (`bg-foreground/10`) paints it. A translucent `fg` keeps
 * its own alpha under the utility's, so `over(c, 1, bg)` is how a translucent surface shows over `bg`.
 */
const over = (fg: Rgba, alpha: number, bg: Rgba) => mixSrgb({ ...bg, a: 1 }, { ...fg, a: 1 }, alpha * fg.a);

/** Each contrast step mixes this much more of the colour it steps toward in. */
const STEP = 0.02;

/** A colour as the browser stores it: 8 bits a channel. */
function quantize(c: Rgba): Rgba {
  const q = (x: number) => Math.round(x * 255) / 255;
  return { r: q(c.r), g: q(c.g), b: q(c.b), a: q(c.a) };
}

/**
 * `c`, mixed in STEP increments toward each colour in `toward`, until `fit` reaches 1; the first
 * to get there wins. Unchanged when it already does; the best it got when none can.
 */
function stepTo(c: Rgba, toward: readonly Rgba[], fit: (x: Rgba) => number): Rgba {
  let best = quantize(c);
  let bestFit = fit(best);
  if (bestFit >= 1) return best;
  const steps = Math.round(1 / STEP);
  for (let k = 1; k <= steps; k++) {
    for (const end of toward) {
      const x = quantize(mix(c, end, k / steps));
      const f = fit(x);
      if (f >= 1) return x;
      if (f > bestFit) [best, bestFit] = [x, f];
    }
  }
  return best;
}

/** A text colour's fit: its worst contrast over its surfaces, as a share of `min`. */
const onAll = (min: number, surfaces: Rgba[]) => (x: Rgba) => Math.min(...surfaces.map((s) => contrast(x, s))) / min;

/** A fill's fit: the worst share of its target any of its texts reaches on it. */
const carries = (texts: TextOn[]) => (x: Rgba) => Math.min(...texts.map((p) => contrast(p.text, p.on(x)) / p.min));

// ── The formulas ─────────────────────────────────────────────────────────

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
const withAlpha = (c: Rgba, a: number): Rgba => ({ ...c, a });

/**
 * Mix amounts, per mode where the hand-tuned palettes differ by mode. Tuned so that each built-in
 * palette's own inputs derive back near its hand-tuned tokens (test/theme/derive.test.ts (a)).
 */
const AMOUNT = {
  light: {
    tintLightness: 0.955,  // a tint's OKLab lightness: at most this,
    tintGap: 0.015,        // and at least this much darker than the background
    edgeSync: 0.4,         // of mutedForeground, into foreground
    edgeDefaultLift: 0.13, // of background, into input
    frameStrong: 0.4,      // of input, into mutedForeground
    frameFaint: 0.64,      // of input, into border
    removedLift: 0.14,     // of background, into destructive
    shadow: 0x14 / 255,    // the shadow's alpha
  },
  dark: {
    tintLightness: 0.28,   // at least this,
    tintGap: 0.04,         // and at least this much lighter than the background
    edgeSync: 0.22,
    edgeDefaultLift: 0,
    frameStrong: 0.7,
    frameFaint: 0.4,
    removedLift: 0,
    shadow: 0x40 / 255,
  },
} as const;
const STATUS_INK = 0.22;     // of black (light) or white (dark), into a status hue, before stepping
const NODE_BORDER_MIX = 0.1; // of mutedForeground, into border
const REF_BORDER_MIX = 0.52; // of foreground, into background
const ASYNC_LIFT = 0.14;     // of white, into ring
const RING_ALPHA = 0x40 / 255;

/**
 * Where a tint starts: the hue mixed into the background until the mix reaches the mode's tint
 * lightness, kept at least the gap away from the background's own lightness. So pale and deep
 * hues give tints of the same depth, as the hand-tuned tints are.
 */
function tintStart(mode: Mode, bg: Rgba, hue: Rgba): Rgba {
  const { tintLightness: L, tintGap: gap } = AMOUNT[mode];
  const [Lb, Lh] = [toOklab(bg)[0], toOklab(hue)[0]];
  const target = mode === 'light' ? Math.min(L, Lb - gap) : Math.max(L, Lb + gap);
  return mix(bg, hue, Math.min(1, Math.max(0, (target - Lb) / (Lh - Lb))));
}

function computeTokens(mode: Mode, ui: Record<UiField, Rgba>, hue: Record<Status, Rgba>, nsHue: Record<Namespace, Rgba>) {
  const k = AMOUNT[mode];
  const { background: bg, foreground: fg, mutedForeground: mutedFg } = ui;
  const at = (a: Rgba, b: Rgba, t: number) => quantize(mix(a, b, t));
  const step = (c: Rgba, min: number, surfaces: Rgba[]) => stepTo(c, [fg, bg], onAll(min, surfaces));

  // The given texts each kind of tint carries, as test/theme/contrast.test.ts checks them.
  const asIs = (x: Rgba) => x;
  const nodeFill = (paint: (x: Rgba) => Rgba): TextOn[] => {
    const badge = (x: Rgba) => quantize(over(mutedFg, 0.15, paint(x))); // .arch-node-badge
    return [
      { text: fg, min: TEXT, on: paint }, { text: mutedFg, min: TEXT, on: paint },
      { text: fg, min: TEXT, on: badge }, { text: mutedFg, min: NON_TEXT, on: badge },
    ];
  };
  const banner: TextOn[] = [
    { text: fg, min: TEXT, on: asIs }, { text: fg, min: TEXT, on: (x) => over(fg, 0.1, x) }, // and its hovered button
  ];
  const faded = (x: Rgba) => quantize(over(x, 0.65, bg)); // a removed node's fill
  // A tint mixed from the background, stepped back toward it until every text it carries reaches
  // its target. A text that misses 4.5:1 on the background itself, or a pair that misses even with
  // the background as the fill, is a given colour's problem: reported in lowContrast, not chased.
  const reachable = (p: TextOn) => contrast(p.text, bg) >= TEXT && contrast(p.text, p.on(bg)) >= p.min;
  const tint = (h: Rgba, texts: TextOn[]) => stepTo(tintStart(mode, bg, h), [bg], carries(texts.filter(reachable)));

  const input = step(ui.input, NON_TEXT, [bg]);
  const t: Partial<Record<Token, Rgba>> = { ...ui, input };

  t.success = tint(hue.success, banner);
  t.warning = tint(hue.warning, [...banner, ...nodeFill(asIs)]); // also the unknown-type node fill
  t.info = tint(hue.info, banner);

  // destructive is a text colour (4.5:1); the removed border is a line, lifted toward the background in light mode.
  const diff = { Added: hue.success, Removed: at(ui.destructive, bg, k.removedLift), Modified: hue.warning };
  t.diffAddedBg = tint(diff.Added, nodeFill(asIs));
  t.diffModifiedBg = tint(diff.Modified, nodeFill(asIs));
  t.diffRemovedBg = tint(diff.Removed, [...nodeFill(faded), { text: ui.destructive, min: TEXT, on: asIs }]);
  for (const kind of ['Added', 'Removed', 'Modified'] as const) {
    t[`diff${kind}Border`] = diff[kind];
    t[`diff${kind}Ring`] = withAlpha(diff[kind], RING_ALPHA);
  }

  for (const n of NAMESPACES) {
    t[`ns${NS[n]}Bg`] = tint(nsHue[n], nodeFill(asIs));
    t[`ns${NS[n]}Border`] = nsHue[n];
  }

  // Status text, on every surface it sits on: its chip, the page, cards and pop-ups, its diff badge.
  const statusSurfaces: Record<Status, Rgba[]> = {
    success: [t.success, bg, ui.card, ui.popover, t.diffAddedBg],
    warning: [t.warning, bg, ui.card, ui.popover, t.diffModifiedBg, over(ui.accent, 0.3, bg)], // and a hovered row
    info: [t.info, bg, ui.card, ui.popover],
  };
  for (const s of STATUS) {
    t[`${s}Border`] = hue[s];
    const shown = statusSurfaces[s].map((surface) => over(surface, 1, bg));
    t[`${s}Foreground`] = step(mix(hue[s], mode === 'light' ? BLACK : WHITE, STATUS_INK), TEXT, shown);
  }

  t.nodeBg = ui.card;
  t.nodeBorder = step(mix(ui.border, mutedFg, NODE_BORDER_MIX), NODE_BORDER, [bg]);
  t.nodeShadow = withAlpha(mode === 'light' ? fg : BLACK, k.shadow);
  t.nodeSelectedBorder = ui.ring;
  t.nodeSelectedRing = withAlpha(ui.ring, RING_ALPHA);
  t.nodeRefBg = mode === 'light' ? bg : ui.muted;
  t.nodeRefBorder = at(bg, fg, REF_BORDER_MIX);

  t.edgeSync = at(fg, mutedFg, k.edgeSync);
  t.edgeAsync = at(ui.ring, WHITE, ASYNC_LIFT);
  t.edgeDefault = step(mix(input, bg, k.edgeDefaultLift), NON_TEXT, [bg]);
  t.canvasDot = ui.border;

  t.frameStrong = step(mix(mutedFg, input, k.frameStrong), NON_TEXT, [bg]);
  t.frameFaint = at(ui.border, input, k.frameFaint);
  t.frameLabel = step(mutedFg, TEXT, [bg]);
  return t as Record<Token, Rgba>;
}

// ── Putting it together ──────────────────────────────────────────────────

/**
 * Every theme token for `theme`: the built-in archcanvas inputs for its mode, overlaid with the
 * host's. Given colours are used as given, except `input`, which is stepped to 3:1. Computed
 * colours that must be read are stepped to their targets.
 */
export function derivePalette(theme: Theme): DerivedPalette {
  const host: Palette = theme.palette ?? {};
  const builtIn = builtinInputs(archcanvas, theme.mode);
  const bad: string[] = [];
  const read = (field: string, given: unknown, fallback: string): Rgba => {
    if (given !== undefined) {
      const c = typeof given === 'string' ? parseColour(given) : null;
      if (c) return quantize(c);
      bad.push(field);
    }
    return quantize(parseColour(fallback) as Rgba);
  };

  const ui = Object.fromEntries(UI_FIELDS.map((f) => [f, read(f, host[f], builtIn[f])])) as Record<UiField, Rgba>;
  const hue = Object.fromEntries(STATUS.map((s) => [s, read(s, host[s], builtIn[s])])) as Record<Status, Rgba>;
  const nsHue = Object.fromEntries(
    NAMESPACES.map((n) => [n, read(`namespaces.${n}`, host.namespaces?.[n], builtIn.namespaces[n])]),
  ) as Record<Namespace, Rgba>;

  const colours = computeTokens(theme.mode, ui, hue, nsHue);
  const tokens = Object.fromEntries(Object.entries(colours).map(([k, c]) => [k, formatColour(c)])) as unknown as ThemeTokens;
  const lowContrast = GIVEN_PAIRS
    .filter(([fg, bg, min]) => contrast(colours[fg], over(colours[bg], 1, colours.background)) < min)
    .map(([fg, bg]) => `${fg} on ${bg}`);
  return { tokens, bad, lowContrast };
}
