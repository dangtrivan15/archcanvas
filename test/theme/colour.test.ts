import { describe, it, expect } from 'vitest';
import {
  contrast, formatColour, fromOklab, mix, mixSrgb, oklabDistance, parseColour, toOklab, type Rgba,
} from '@/core/theme/colour';

const rgba = (r: number, g: number, b: number, a = 1): Rgba => ({ r: r / 255, g: g / 255, b: b / 255, a });

function parsed(input: string): Rgba {
  const c = parseColour(input);
  if (!c) throw new Error(`expected ${JSON.stringify(input)} to parse`);
  return c;
}

function expectRgba(actual: Rgba | null, expected: Rgba, digits = 6) {
  expect(actual).not.toBeNull();
  for (const k of ['r', 'g', 'b', 'a'] as const) expect(actual![k], k).toBeCloseTo(expected[k], digits);
}

// sRGB red and blue in OKLab (Björn Ottosson's reference values).
const RED_LAB = [0.6279554, 0.2248631, 0.1258463] as const;
const BLUE_LAB = [0.4520137, -0.032457, -0.3115281] as const;

describe('parseColour', () => {
  it('reads every hex length', () => {
    expectRgba(parseColour('#fff'), rgba(255, 255, 255));
    expectRgba(parseColour('#0f08'), rgba(0, 255, 0, 0x88 / 255));
    expectRgba(parseColour('#2563eb'), rgba(37, 99, 235));
    expectRgba(parseColour('#2563eb40'), rgba(37, 99, 235, 64 / 255));
  });

  it('reads rgb() and rgba() in comma and space syntax, with percentages and an alpha', () => {
    expectRgba(parseColour('rgb(37, 99, 235)'), rgba(37, 99, 235));
    expectRgba(parseColour('rgba(37,99,235,0.5)'), rgba(37, 99, 235, 0.5));
    expectRgba(parseColour('rgb(37 99 235 / 50%)'), rgba(37, 99, 235, 0.5));
    expectRgba(parseColour('rgba(37 99 235 / .25)'), rgba(37, 99, 235, 0.25));
    expectRgba(parseColour('rgb(100%, 0%, 50%)'), { r: 1, g: 0, b: 0.5, a: 1 });
  });

  it('reads hsl() and hsla() in comma and space syntax, with angle units and an alpha', () => {
    expectRgba(parseColour('hsl(120, 100%, 50%)'), rgba(0, 255, 0));
    expectRgba(parseColour('hsl(0 100% 50% / 0.25)'), rgba(255, 0, 0, 0.25));
    expectRgba(parseColour('hsla(240, 100%, 50%, 50%)'), rgba(0, 0, 255, 0.5));
    expectRgba(parseColour('hsl(0.5turn 100% 50%)'), rgba(0, 255, 255));
    expectRgba(parseColour('hsl(210deg 50% 40%)'), rgba(51, 102, 153));
  });

  it('reads oklch() and oklab(), with L as a number or a percentage and an optional alpha', () => {
    const red = rgba(255, 0, 0);
    expectRgba(parseColour(`oklab(${RED_LAB.join(' ')})`), red, 4);
    expectRgba(parseColour('oklch(0.6279554 0.2576833 29.2338851)'), red, 4);
    expectRgba(parseColour('oklch(62.79554% 0.2576833 29.2338851deg)'), red, 4);
    expectRgba(parseColour('oklab(1 0 0)'), rgba(255, 255, 255), 4);
    // L = 0.5 is linear 0.125, which sRGB encodes as 0.38857.
    expectRgba(parseColour('oklab(50% 0 0 / 0.5)'), { r: 0.38857, g: 0.38857, b: 0.38857, a: 0.5 }, 4);
  });

  it('ignores case and surrounding whitespace', () => {
    expectRgba(parseColour('  #FFF  '), rgba(255, 255, 255));
    expectRgba(parseColour('RGB(1 2 3)'), rgba(1, 2, 3));
    expectRgba(parseColour('\tOKLab(1 0 0)\n'), rgba(255, 255, 255), 4);
  });

  it('clamps out-of-gamut colours to sRGB', () => {
    const c = parsed('oklch(0.7 0.4 150)');
    for (const k of ['r', 'g', 'b'] as const) {
      expect(c[k]).toBeGreaterThanOrEqual(0);
      expect(c[k]).toBeLessThanOrEqual(1);
    }
    expectRgba(parseColour('rgb(300 -20 0 / 2)'), rgba(255, 0, 0));
  });

  it.each(['red', 'var(--x)', '#12', '', 'rgb(1,2)', 'transparent', 'none', 'rgb(none 0 0)', 'rgb(1, 2 3)', 'oklab(1, 0, 0)', '#ggg', 'rgb(1 2 3 4)'])(
    'rejects %j',
    (input) => {
      expect(parseColour(input)).toBeNull();
    },
  );
});

describe('OKLab', () => {
  it('converts sRGB red and blue to their reference values, and back', () => {
    const lab = toOklab(rgba(255, 0, 0));
    RED_LAB.forEach((v, i) => expect(lab[i]).toBeCloseTo(v, 5));
    expectRgba(fromOklab([...BLUE_LAB]), rgba(0, 0, 255), 5);
    expectRgba(fromOklab([1, 0, 0], 0.5), rgba(255, 255, 255, 0.5), 5);
  });
});

describe('mix', () => {
  const red = rgba(255, 0, 0);
  const blue = rgba(0, 0, 255);

  it('returns a at t = 0 and b at t = 1', () => {
    expectRgba(mix(red, blue, 0), red, 5);
    expectRgba(mix(red, blue, 1), blue, 5);
  });

  it('interpolates in OKLab: the red–blue midpoint is the mean of their OKLab values', () => {
    const lab = toOklab(mix(red, blue, 0.5));
    const mid = RED_LAB.map((v, i) => (v + BLUE_LAB[i]) / 2);
    mid.forEach((v, i) => expect(lab[i]).toBeCloseTo(v, 5));
  });

  it('mixes black and white to #636363, as color-mix(in oklab) does', () => {
    expect(formatColour(mix(rgba(0, 0, 0), rgba(255, 255, 255), 0.5))).toBe('#636363');
  });

  it('weights toward b by t', () => {
    // 25% of white into black: L = 0.25.
    expect(toOklab(mix(rgba(0, 0, 0), rgba(255, 255, 255), 0.25))[0]).toBeCloseTo(0.25, 5);
  });

  it('premultiplies alpha: red mixed 75% into transparent is red at 25% opacity', () => {
    expectRgba(mix(red, { r: 0, g: 0, b: 0, a: 0 }, 0.75), rgba(255, 0, 0, 0.25), 5);
  });
});

describe('mixSrgb', () => {
  it('interpolates the encoded channels: primary 90% with black is color-mix(in srgb) primary-hover', () => {
    // The browser stores #ffffff 90% + black as rgb(230 230 230) (test/theme/contrast.test.ts "shade").
    expect(formatColour(mixSrgb(rgba(255, 255, 255), rgba(0, 0, 0), 0.1))).toBe('#e6e6e6');
    expectRgba(mixSrgb(rgba(255, 0, 0), rgba(0, 0, 255), 0.5), { r: 0.5, g: 0, b: 0.5, a: 1 });
  });

  it('premultiplies alpha', () => {
    expectRgba(mixSrgb(rgba(255, 0, 0), { r: 0, g: 0, b: 0, a: 0 }, 0.75), rgba(255, 0, 0, 0.25), 6);
  });
});

describe('contrast', () => {
  it('is 21 for black on white, and 1 for a colour on itself', () => {
    expect(contrast(parsed('#000'), parsed('#fff'))).toBeCloseTo(21, 6);
    expect(contrast(parsed('#907aa9'), parsed('#907aa9'))).toBeCloseTo(1, 6);
  });

  it('is symmetric for opaque colours', () => {
    expect(contrast(parsed('#2563eb'), parsed('#fafafe'))).toBeCloseTo(contrast(parsed('#fafafe'), parsed('#2563eb')), 10);
  });

  it('composites a translucent foreground over the background first', () => {
    // Black at 128/255 over white is exactly 127/255 grey.
    expect(contrast(parsed('#00000080'), parsed('#fff'))).toBeCloseTo(contrast(parsed('#7f7f7f'), parsed('#fff')), 10);
    expect(contrast(parsed('#00000080'), parsed('#fff'))).toBeLessThan(contrast(parsed('#000'), parsed('#fff')));
  });
});

describe('formatColour', () => {
  it('writes #rrggbb for an opaque colour and #rrggbbaa for a translucent one', () => {
    expect(formatColour(parsed('#2563EB'))).toBe('#2563eb');
    expect(formatColour(parsed('#2563eb40'))).toBe('#2563eb40');
    expect(formatColour(rgba(37, 99, 235, 0.25))).toBe('#2563eb40');
  });

  it('rounds each channel to 8 bits, and drops an alpha that rounds to opaque', () => {
    // 127.5 → 128, 127.76 → 128, 127.25 → 127; alpha 254.7 → 255.
    expect(formatColour({ r: 0.5, g: 0.501, b: 0.499, a: 0.999 })).toBe('#80807f');
    expect(formatColour({ r: 1.2, g: -0.1, b: 0, a: 1 })).toBe('#ff0000');
  });
});

describe('oklabDistance', () => {
  it('is 0 for the same colour and 1 between black and white', () => {
    expect(oklabDistance(parsed('#2563eb'), parsed('#2563eb'))).toBe(0);
    expect(oklabDistance(parsed('#000'), parsed('#fff'))).toBeCloseTo(1, 5);
  });

  it('is the Euclidean distance between the OKLab coordinates', () => {
    const d = Math.hypot(...RED_LAB.map((v, i) => v - BLUE_LAB[i]));
    expect(oklabDistance(parsed('#f00'), parsed('#00f'))).toBeCloseTo(d, 5);
  });
});
