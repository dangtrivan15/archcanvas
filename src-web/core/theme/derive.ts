// The embed's theme: every ThemeTokens colour, derived from the palette a host hands in.
// Pure: it never warns or touches the DOM; the component reports `bad` and `lowContrast`.
import type { Namespace, Palette, Theme } from '@/embed/contract';
import { contrast, formatColour, mix, parseColour, toOklab, type Rgba } from './colour';
import { archcanvas } from './palettes/archcanvas';
import type { ThemePalette, ThemeTokens } from './types';

type Mode = Theme['mode'];
type Token = keyof ThemeTokens;

export interface DerivedPalette {
  tokens: ThemeTokens;
  /** Input fields that aren't a colour ArchCanvas reads, as `'border'` or `'namespaces.data'`. */
  bad: string[];
  /** Pairs of given colours below their contrast target, as `'mutedForeground on background'`. */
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

/** Each contrast step mixes this much more of the foreground (or the background) in. */
const STEP = 0.02;

/** A colour as the browser stores it: 8 bits a channel. */
function quantize(c: Rgba): Rgba {
  const q = (x: number) => Math.round(x * 255) / 255;
  return { r: q(c.r), g: q(c.g), b: q(c.b), a: q(c.a) };
}

/**
 * `c`, mixed in STEP increments toward the foreground or the background, whichever reaches `min`
 * on every surface first. Unchanged when it already does; the best it got when neither can.
 */
function stepTo(c: Rgba, min: number, surfaces: Rgba[], toward: readonly Rgba[]): Rgba {
  const worst = (x: Rgba) => Math.min(...surfaces.map((s) => contrast(x, s)));
  let best = quantize(c);
  let bestRatio = worst(best);
  if (bestRatio >= min) return best;
  const steps = Math.round(1 / STEP);
  for (let k = 1; k <= steps; k++) {
    for (const end of toward) {
      const x = quantize(mix(c, end, k / steps));
      const r = worst(x);
      if (r >= min) return x;
      if (r > bestRatio) [best, bestRatio] = [x, r];
    }
  }
  return best;
}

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
    tintLightness: 0.962,  // the OKLab lightness of every tint
    edgeSync: 0.4,         // of mutedForeground, into foreground
    edgeDefaultLift: 0.13, // of background, into input
    frameStrong: 0.4,      // of input, into mutedForeground
    frameFaint: 0.64,      // of input, into border
    removedLift: 0.14,     // of background, into destructive
    shadow: 0x14 / 255,    // the shadow's alpha
  },
  dark: {
    tintLightness: 0.28,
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

function computeTokens(mode: Mode, ui: Record<UiField, Rgba>, hue: Record<Status, Rgba>, nsHue: Record<Namespace, Rgba>) {
  const k = AMOUNT[mode];
  const { background: bg, foreground: fg, mutedForeground: mutedFg } = ui;
  const step = (c: Rgba, min: number, surfaces: Rgba[]) => stepTo(c, min, surfaces, [fg, bg]);
  const at = (a: Rgba, b: Rgba, t: number) => quantize(mix(a, b, t));
  // A tint is the hue mixed into white (light) or black (dark) until it reaches one lightness, so
  // pale and deep hues give tints of the same depth, as the hand-tuned palettes' tints are.
  const paper = mode === 'light' ? WHITE : BLACK;
  const tint = (h: Rgba) => {
    const [Lp, Lh] = [toOklab(paper)[0], toOklab(h)[0]];
    return at(paper, h, Math.min(1, Math.max(0, (k.tintLightness - Lp) / (Lh - Lp))));
  };

  const input = step(ui.input, NON_TEXT, [bg]);
  const t: Partial<Record<Token, Rgba>> = { ...ui, input };

  for (const s of STATUS) {
    t[s] = tint(hue[s]);
    t[`${s}Border`] = hue[s];
    t[`${s}Foreground`] = step(mix(hue[s], mode === 'light' ? BLACK : WHITE, STATUS_INK), TEXT, [t[s]]);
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

  // destructive is a text colour (4.5:1); the removed border is a line, lifted toward the background in light mode.
  const diff = { Added: hue.success, Removed: at(ui.destructive, bg, k.removedLift), Modified: hue.warning };
  for (const kind of ['Added', 'Removed', 'Modified'] as const) {
    t[`diff${kind}Bg`] = tint(diff[kind]);
    t[`diff${kind}Border`] = diff[kind];
    t[`diff${kind}Ring`] = withAlpha(diff[kind], RING_ALPHA);
  }

  for (const n of NAMESPACES) {
    t[`ns${NS[n]}Bg`] = tint(nsHue[n]);
    t[`ns${NS[n]}Border`] = nsHue[n];
  }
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
    .filter(([fg, bg, min]) => contrast(colours[fg], colours[bg]) < min)
    .map(([fg, bg]) => `${fg} on ${bg}`);
  return { tokens, bad, lowContrast };
}
