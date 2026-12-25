// Colour maths for palettes a host hands in: parse CSS colours, mix in OKLab, measure WCAG 2 contrast.
// Pure and dependency-free; derive.ts builds the embed's theme from it.

/** sRGB channels and alpha, each 0–1. */
export interface Rgba { r: number; g: number; b: number; a: number }

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// ── Parsing ──────────────────────────────────────────────────────────────

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const NUMBER_RE = new RegExp(`^${NUM}$`);
const PERCENT_RE = new RegExp(`^(${NUM})%$`);
const ANGLE_RE = new RegExp(`^(${NUM})(deg|grad|rad|turn)?$`);
const DEGREES_PER: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/** A number, or a percentage scaled so that 100% is `full`. */
function numberOrPercent(token: string, full: number): number | null {
  if (NUMBER_RE.test(token)) return Number(token);
  const pct = PERCENT_RE.exec(token);
  return pct ? (Number(pct[1]) / 100) * full : null;
}

/** An angle in degrees. */
function angle(token: string): number | null {
  const m = ANGLE_RE.exec(token);
  return m ? Number(m[1]) * DEGREES_PER[m[2] ?? 'deg'] : null;
}

/** An alpha: a number or a percentage, 0–1 once clamped. */
const alphaOf = (token: string | undefined): number | null => (token === undefined ? 1 : numberOrPercent(token, 1));

/**
 * The function's arguments as three channel tokens and an optional alpha token.
 * Comma syntax (`rgb(1, 2, 3, 0.5)`) only where CSS allows it; space syntax takes `/ alpha`.
 */
function args(body: string, commas: boolean): { channels: string[]; alpha?: string } | null {
  if (body.includes(',')) {
    if (!commas || body.includes('/')) return null;
    const parts = body.split(',').map((s) => s.trim());
    if ((parts.length !== 3 && parts.length !== 4) || parts.some((p) => p === '' || /\s/.test(p))) return null;
    return { channels: parts.slice(0, 3), alpha: parts[3] };
  }
  const [main, alpha, extra] = body.split('/').map((s) => s.trim());
  if (extra !== undefined || alpha === '' || /\s/.test(alpha ?? '')) return null;
  const channels = main.split(/\s+/).filter(Boolean);
  return channels.length === 3 ? { channels, alpha } : null;
}

function parseHex(hex: string): Rgba | null {
  if (!/^[0-9a-f]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null;
  const full = hex.length <= 4 ? [...hex].map((ch) => ch + ch).join('') : hex;
  const [r, g, b, a = 255] = (full.match(/../g) ?? []).map((h) => parseInt(h, 16));
  return { r: r / 255, g: g / 255, b: b / 255, a: a / 255 };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/**
 * A CSS colour as sRGB, or null. Accepts hex (#rgb, #rgba, #rrggbb, #rrggbbaa), rgb()/rgba() and
 * hsl()/hsla() in comma or space syntax, and oklab()/oklch(). Named colours, `transparent`, `none`
 * and `var()` are not read. Out-of-gamut values are clamped to sRGB.
 */
export function parseColour(input: string): Rgba | null {
  const s = input.trim().toLowerCase();
  if (s.startsWith('#')) return parseHex(s.slice(1));
  const fn = /^(rgba?|hsla?|oklab|oklch)\((.*)\)$/.exec(s);
  if (!fn) return null;
  const [, name, body] = fn;
  const parts = args(body, name.startsWith('rgb') || name.startsWith('hsl'));
  if (!parts) return null;
  const a = alphaOf(parts.alpha);
  if (a === null) return null;
  const [t0, t1, t2] = parts.channels;

  let rgb: [number, number, number] | null = null;
  if (name.startsWith('rgb')) {
    const ch = [t0, t1, t2].map((t) => numberOrPercent(t, 255));
    if (ch.every((v): v is number => v !== null)) rgb = ch.map((v) => v / 255) as [number, number, number];
  } else if (name.startsWith('hsl')) {
    const [h, sat, light] = [angle(t0), numberOrPercent(t1, 100), numberOrPercent(t2, 100)];
    if (h !== null && sat !== null && light !== null) {
      rgb = hslToRgb(((h % 360) + 360) % 360, clamp01(sat / 100), clamp01(light / 100));
    }
  } else {
    // oklab: 100% is 1 for L and 0.4 for a/b; oklch: 0.4 for C, and H is an angle.
    const L = numberOrPercent(t0, 1);
    if (L === null) return null;
    if (name === 'oklab') {
      const [la, lb] = [numberOrPercent(t1, 0.4), numberOrPercent(t2, 0.4)];
      if (la !== null && lb !== null) rgb = labToRgb([L, la, lb]);
    } else {
      const [C, H] = [numberOrPercent(t1, 0.4), angle(t2)];
      if (C !== null && H !== null) {
        const rad = (H * Math.PI) / 180;
        rgb = labToRgb([L, Math.max(0, C) * Math.cos(rad), Math.max(0, C) * Math.sin(rad)]);
      }
    }
  }
  if (!rgb) return null;
  return { r: clamp01(rgb[0]), g: clamp01(rgb[1]), b: clamp01(rgb[2]), a: clamp01(a) };
}

// ── OKLab (Björn Ottosson's matrices, on linear sRGB) ───────────────────

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** OKLab [L, a, b] of the colour's sRGB channels; alpha is not part of it. */
export function toOklab(c: Rgba): [number, number, number] {
  const [r, g, b] = [c.r, c.g, c.b].map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Unclamped sRGB channels of an OKLab colour. */
function labToRgb([L, a, b]: [number, number, number]): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(fromLinear) as [number, number, number];
}

/** The sRGB colour of an OKLab value, clamped to the sRGB gamut. */
export function fromOklab(lab: [number, number, number], alpha = 1): Rgba {
  const [r, g, b] = labToRgb(lab);
  return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(alpha) };
}

// ── Mixing ───────────────────────────────────────────────────────────────

type Space = { to: (c: Rgba) => number[]; from: (v: number[], alpha: number) => Rgba };

const OKLAB: Space = { to: toOklab, from: (v, alpha) => fromOklab(v as [number, number, number], alpha) };
const SRGB: Space = {
  to: (c) => [c.r, c.g, c.b],
  from: ([r, g, b], alpha) => ({ r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(alpha) }),
};

/** CSS color-mix(): `a` weighted 1 − t and `b` weighted t, premultiplied by alpha. */
function interpolate(space: Space, a: Rgba, b: Rgba, t: number): Rgba {
  const alpha = a.a * (1 - t) + b.a * t;
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const [va, vb] = [space.to(a), space.to(b)];
  return space.from(va.map((x, i) => (x * a.a * (1 - t) + vb[i] * b.a * t) / alpha), alpha);
}

/** `color-mix(in oklab, a (1 − t)·100%, b)`: t = 0 gives a, t = 1 gives b. */
export const mix = (a: Rgba, b: Rgba, t: number): Rgba => interpolate(OKLAB, a, b, t);

/** `color-mix(in srgb, a (1 − t)·100%, b)`. */
export const mixSrgb = (a: Rgba, b: Rgba, t: number): Rgba => interpolate(SRGB, a, b, t);

// ── Measuring and writing ───────────────────────────────────────────────

/** WCAG 2 relative luminance (its own 0.03928 knee, as test/theme/contrast.test.ts uses). */
function luminance(c: Rgba): number {
  const lin = (x: number) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** The WCAG 2 contrast ratio of `fg` painted over `bg`; `bg` is taken as opaque. */
export function contrast(fg: Rgba, bg: Rgba): number {
  const painted = mixSrgb({ ...bg, a: 1 }, { ...fg, a: 1 }, fg.a);
  const [l1, l2] = [luminance(painted), luminance(bg)];
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** `#rrggbb`, or `#rrggbbaa` when the alpha rounds below 255: each channel at 8 bits, as the browser stores it. */
export function formatColour(c: Rgba): string {
  const byte = (x: number) => Math.round(clamp01(x) * 255);
  const hex = (x: number) => byte(x).toString(16).padStart(2, '0');
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}${byte(c.a) < 255 ? hex(c.a) : ''}`;
}

/** Euclidean distance between two colours' OKLab coordinates; alpha is not compared. */
export function oklabDistance(a: Rgba, b: Rgba): number {
  const [la, lb] = [toOklab(a), toOklab(b)];
  return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
}
