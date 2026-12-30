import { describe, it, expect } from 'vitest';
import { contrast, formatColour, mixSrgb, oklabDistance, parseColour, toOklab, type Rgba } from '@/core/theme/colour';
import { builtinInputs, derivePalette } from '@/core/theme/derive';
import { palettes } from '@/core/theme/palettes';
import { archcanvas } from '@/core/theme/palettes/archcanvas';
import type { ThemeTokens } from '@/core/theme/types';
import type { Namespace, Palette, Theme } from '@/embed/contract';
import { CORPORATE_BLUE, ROSE_PINE_DAWN } from './hostPalettes';

type Token = keyof ThemeTokens;
const MODES = ['light', 'dark'] as const;
const STATUS = ['success', 'warning', 'info'] as const;
const NS = ['Compute', 'Data', 'Messaging', 'Network', 'Client', 'Integration', 'Security', 'Observability', 'Ai'] as const;
const UI_FIELDS = [
  'background', 'foreground', 'card', 'cardForeground', 'popover', 'popoverForeground', 'muted', 'mutedForeground',
  'border', 'input', 'ring', 'primary', 'primaryForeground', 'secondary', 'secondaryForeground', 'accent',
  'accentForeground', 'destructive', 'destructiveForeground',
] as const;

function rgba(colour: string): Rgba {
  const c = parseColour(colour);
  if (!c) throw new Error(`not a colour: ${colour}`);
  return c;
}

/** A translucent token as it paints over the canvas; opaque tokens are unchanged. */
const painted = (c: Rgba, bg: Rgba) => mixSrgb({ ...bg, a: 1 }, { ...c, a: 1 }, c.a);

const ratio = (t: ThemeTokens, fg: Token, bg: Token) => contrast(rgba(t[fg]), rgba(t[bg]));

/** The tokens whose values differ between two derivations. */
const changed = (a: ThemeTokens, b: ThemeTokens) => (Object.keys(a) as Token[]).filter((k) => a[k] !== b[k]).sort();

// ── (a) Closeness ────────────────────────────────────────────────────────

/**
 * A derived token counts as close when it is within this OKLab distance of the hand-tuned one,
 * measured as painted over the palette's background (so translucent tokens compare as seen).
 * About three just-noticeable differences (OKLab's JND is ~0.02): visibly the same colour.
 */
const CLOSE = 0.06;

const MOCHA_TINT =
  "Mocha's hand-tuned tints drop its background's blue cast; a pale hue mixed into that background keeps some of it, and adds little colour at that depth";

/**
 * Tokens that can't be close, per palette and mode, and why. Keep this short. Where the palettes
 * disagree, the formulas follow archcanvas, the palette a host falls back to.
 */
const FAR: Record<string, Partial<Record<Token, string>>> = {
  'archcanvas light': {
    warningForeground: 'hand-tuned amber-800 at 6.4:1 on its tint; the derivation steps only as far as 4.5:1',
    successForeground: 'hand-tuned green-800 at 6.5:1 on its tint; the derivation steps only as far as 4.5:1',
  },
  'archcanvas dark': {
    nodeSelectedBorder: 'hand-picked blue; the palette\'s ring, which selection follows, is grey',
    nodeSelectedRing: 'hand-picked blue; the palette\'s ring, which selection follows, is grey',
    edgeAsync: 'hand-picked indigo; the palette\'s ring, which async edges follow, is grey',
    diffAddedBorder: 'green-400, a step lighter than the green-500 success hue',
    diffModifiedBorder: 'yellow-400, a different hue from the amber-500 warning hue',
    nsNetworkBg: 'purple-950 is far more saturated than its purple-400 hue mixed into the background can be',
    nsObservabilityBg: 'fuchsia-950 is far more saturated than its fuchsia-400 hue mixed into the background can be',
  },
  'rose-pine light': {
    frameLabel: 'labels zones in foreground; archcanvas and catppuccin use muted-foreground',
  },
  'rose-pine dark': {
    frameStrong: 'draws zone boundaries in muted-foreground; archcanvas dark uses its darker input grey',
  },
  'catppuccin light': {
    edgeDefault: 'hand-tuned at 2.3:1 on the background, below the 3:1 the derivation must reach',
  },
  // Three pale hues (green, yellow, peach), each a status, diff or namespace tint.
  'catppuccin dark': Object.fromEntries(
    (['success', 'diffAddedBg', 'nsDataBg', 'warning', 'diffModifiedBg', 'nsMessagingBg', 'nsClientBg'] as const).map((k) => [k, MOCHA_TINT]),
  ),
};

describe('derivePalette (a): the built-in palettes derive back to their hand-tuned tokens', () => {
  for (const p of palettes) {
    for (const mode of MODES) {
      it(`${p.name} ${mode}: every token is within ${CLOSE}, except the listed ones`, () => {
        const { tokens, bad, lowContrast } = derivePalette({ mode, palette: builtinInputs(p, mode) });
        expect(Object.keys(tokens).sort()).toEqual(Object.keys(p[mode]).sort());
        expect(bad).toEqual([]);
        expect(lowContrast).toEqual([]);
        const bg = rgba(p[mode].background);
        const far = (Object.keys(tokens) as Token[])
          .filter((k) => oklabDistance(painted(rgba(tokens[k]), bg), painted(rgba(p[mode][k]), bg)) > CLOSE)
          .sort();
        expect(far).toEqual(Object.keys(FAR[`${p.id} ${mode}`] ?? {}).sort());
      });
    }
  }

  it('lists no more than a fifth of the tokens as exceptions in any palette and mode', () => {
    const limit = Object.keys(archcanvas.light).length / 5;
    for (const list of Object.values(FAR)) expect(Object.keys(list).length).toBeLessThanOrEqual(limit);
  });
});

// ── (b) Targets ──────────────────────────────────────────────────────────

const TARGETS: [Token, Token, number][] = [
  ['successForeground', 'success', 4.5],
  ['warningForeground', 'warning', 4.5],
  ['infoForeground', 'info', 4.5],
  ['frameLabel', 'background', 4.5],
  ['edgeDefault', 'background', 3],
  ['frameStrong', 'background', 3],
  ['input', 'background', 3],
  ['nodeBorder', 'background', 1.5],
];

/** The reviewer's host: muted text at 4.74:1 on white, so no given pair reports it. */
const GREY_MUTED_HOST: Palette = { background: '#ffffff', mutedForeground: '#737373' };
/** A dark host whose canvas is lighter than the built-in tints' depth. */
const SLATE_HOST: Palette = { background: '#3b4252' };
/** A dark host whose muted, accent, border and input are white washes, as shadcn's dark tokens are. */
const TRANSLUCENT_HOST: Palette = {
  background: '#0a0a0a', foreground: '#fafafa', card: '#171717', popover: '#171717', mutedForeground: '#a1a1a1',
  muted: 'rgb(255 255 255 / 8%)', accent: 'rgb(255 255 255 / 10%)', accentForeground: '#fafafa',
  border: 'rgb(255 255 255 / 10%)', input: 'rgb(255 255 255 / 15%)',
};

const BUILT_IN_THEMES: [string, Theme][] = palettes.flatMap((p) =>
  MODES.map((mode): [string, Theme] => [`${p.name} ${mode}`, { mode, palette: builtinInputs(p, mode) }]));
const THEMES: [string, Theme][] = [
  ...BUILT_IN_THEMES,
  ['the Rosé Pine Dawn host', { mode: 'light', palette: ROSE_PINE_DAWN }],
  ['the corporate blue host', { mode: 'light', palette: CORPORATE_BLUE }],
  ['the grey-muted host', { mode: 'light', palette: GREY_MUTED_HOST }],
  ['the slate host', { mode: 'dark', palette: SLATE_HOST }],
  ['the translucent host', { mode: 'dark', palette: TRANSLUCENT_HOST }],
];

// Surfaces as test/theme/contrast.test.ts paints them: a token, or one colour at an alpha over another.
type Paint = (t: ThemeTokens) => Rgba;
const tok = (k: Token): Paint => (t) => rgba(t[k]);
const over = (fg: Paint, alpha: number, bg: Paint, rounded = false): Paint => (t) => {
  // A translucent colour keeps its own alpha under the utility's, as `color-mix(…, transparent)` paints it.
  const c = mixSrgb({ ...bg(t), a: 1 }, { ...fg(t), a: 1 }, alpha * fg(t).a);
  return rounded ? rgba(formatColour(c)) : c;
};

/** Every surface status text sits on (contrast.test.ts), each at 4.5:1. */
const STATUS_ON: [Token, string, Paint][] = [
  ...STATUS.flatMap((s): [Token, string, Paint][] =>
    ([s, 'background', 'card', 'popover'] as const).map((k) => [`${s}Foreground`, k, tok(k)])),
  ['successForeground', 'diffAddedBg', tok('diffAddedBg')],
  ['warningForeground', 'diffModifiedBg', tok('diffModifiedBg')],
  ['warningForeground', 'accent/30 over background', over(tok('accent'), 0.3, tok('background'))],
];

/** A given text on a computed tint: `on` paints the surface from the fill, so it can be tried on the background too. */
interface OnTint { text: Token; min: number; fill: Token; surface: string; on: (fill: Paint) => Paint }
const NODE_FILLS: [Token, string, (fill: Paint) => Paint][] = [
  ...(['warning', 'diffAddedBg', 'diffModifiedBg', ...NS.map((n) => `ns${n}Bg` as Token)] as Token[])
    .map((k): [Token, string, (fill: Paint) => Paint] => [k, k, (f) => f]),
  ['diffRemovedBg', 'diffRemovedBg faded 65% over background', (f) => over(f, 0.65, tok('background'), true)],
];
const TINT_PAIRS: OnTint[] = [
  ...NODE_FILLS.flatMap(([fill, name, paint]): OnTint[] => {
    const badge = (f: Paint) => over(tok('mutedForeground'), 0.15, paint(f), true);
    return [
      { text: 'foreground', min: 4.5, fill, surface: name, on: paint },
      { text: 'mutedForeground', min: 4.5, fill, surface: name, on: paint },
      { text: 'foreground', min: 4.5, fill, surface: `the badge over ${name}`, on: badge },
      { text: 'mutedForeground', min: 3, fill, surface: `the badge over ${name}`, on: badge },
    ];
  }),
  ...STATUS.flatMap((s): OnTint[] => [
    { text: 'foreground', min: 4.5, fill: s, surface: `${s} banner`, on: (f) => f },
    { text: 'foreground', min: 4.5, fill: s, surface: `foreground/10 over the ${s} banner`, on: (f) => over(tok('foreground'), 0.1, f) },
  ]),
  { text: 'destructive', min: 4.5, fill: 'diffRemovedBg', surface: 'diffRemovedBg', on: (f) => f },
];

/** A pair the tints can't be asked to meet: its text misses 4.5:1 on the background, or the pair misses with the background as the fill. */
const unreachable = (t: ThemeTokens, p: OnTint) =>
  ratio(t, p.text, 'background') < 4.5 || contrast(rgba(t[p.text]), p.on(tok('background'))(t)) < p.min;

describe('derivePalette (b): every computed colour reaches its contrast target', () => {
  for (const [name, theme] of THEMES) {
    for (const [fg, bg, min] of TARGETS) {
      it(`${name}: ${fg} on ${bg} ≥ ${min}`, () => {
        expect(ratio(derivePalette(theme).tokens, fg, bg)).toBeGreaterThanOrEqual(min);
      });
    }

    it(`${name}: status text reaches 4.5 on every surface it sits on`, () => {
      const { tokens } = derivePalette(theme);
      const low = STATUS_ON.filter(([fg, , paint]) => contrast(rgba(tokens[fg]), paint(tokens)) < 4.5).map(([fg, s]) => `${fg} on ${s}`);
      expect(low).toEqual([]);
    });

    it(`${name}: every tint carries the given text drawn on it`, () => {
      const { tokens } = derivePalette(theme);
      const low = TINT_PAIRS
        .filter((p) => !unreachable(tokens, p) && contrast(rgba(tokens[p.text]), p.on(tok(p.fill))(tokens)) < p.min)
        .map((p) => `${p.text} on ${p.surface}`);
      expect(low).toEqual([]);
    });
  }

  for (const [name, theme] of BUILT_IN_THEMES) {
    it(`${name}: every tint pair is one the tints must meet`, () => {
      const { tokens } = derivePalette(theme);
      expect(TINT_PAIRS.filter((p) => unreachable(tokens, p)).map((p) => `${p.text} on ${p.surface}`)).toEqual([]);
    });
  }

  it('leaves a text that misses even on the background to its given pair, reported once', () => {
    // The Rosé Pine Dawn host's muted text (4.02:1) and destructive (3.84:1) miss on the page itself.
    const { tokens, lowContrast } = derivePalette({ mode: 'light', palette: ROSE_PINE_DAWN });
    for (const text of ['mutedForeground', 'destructive'] as const) {
      expect(ratio(tokens, text, 'background')).toBeLessThan(4.5);
      expect(lowContrast.filter((p) => p === `${text} on background`)).toHaveLength(1);
      expect(lowContrast.some((p) => /Bg|warning|success|info/.test(p))).toBe(false);
    }
  });

  it("steps the tints for the grey-muted host's muted text, which only misses on the tints", () => {
    const { tokens, lowContrast } = derivePalette({ mode: 'light', palette: GREY_MUTED_HOST });
    expect(ratio(tokens, 'mutedForeground', 'background')).toBeCloseTo(4.74, 2);
    expect(lowContrast).not.toContain('mutedForeground on background');
    for (const [fill, name, paint] of NODE_FILLS) {
      expect(contrast(rgba(tokens.mutedForeground), paint(tok(fill))(tokens)), name).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// ── (c) Fallbacks ────────────────────────────────────────────────────────

describe('derivePalette (c): missing inputs come from the built-in archcanvas palette', () => {
  for (const mode of MODES) {
    it(`no palette in ${mode} mode derives from the archcanvas ${mode} inputs`, () => {
      const derived = derivePalette({ mode });
      expect(derived).toEqual(derivePalette({ mode, palette: builtinInputs(archcanvas, mode) }));
      for (const f of UI_FIELDS) expect(derived.tokens[f]).toBe(archcanvas[mode][f]);
    });
  }

  // Each input changes exactly the tokens its formulas read.
  const CASES: [string, Palette, Token[]][] = [
    ['primary', { primary: '#7c3aed' }, ['primary']],
    ['ring', { ring: '#7c3aed' }, ['edgeAsync', 'nodeSelectedBorder', 'nodeSelectedRing', 'ring']],
    ['the warning hue', { warning: '#e0a000' },
      ['diffModifiedBg', 'diffModifiedBorder', 'diffModifiedRing', 'warning', 'warningBorder', 'warningForeground']],
    ['a namespace hue', { namespaces: { data: '#0d9488' } }, ['nsDataBg', 'nsDataBorder']],
  ];
  for (const [name, palette, expected] of CASES) {
    it(`a palette giving only ${name} changes only the tokens derived from it`, () => {
      expect(changed(derivePalette({ mode: 'light' }).tokens, derivePalette({ mode: 'light', palette }).tokens)).toEqual(expected);
    });
  }
});

// ── (d) Bad colours ──────────────────────────────────────────────────────

describe('derivePalette (d): an unreadable colour falls back to the built-in one', () => {
  it('names each bad field and derives as if it were missing', () => {
    const derived = derivePalette({ mode: 'light', palette: { border: 'nope', namespaces: { data: 'var(--x)' } } });
    expect(derived.bad).toEqual(['border', 'namespaces.data']);
    expect(derived.tokens).toEqual(derivePalette({ mode: 'light' }).tokens);
  });

  it('treats a value that is not a string as bad', () => {
    const palette = { primary: 42 } as unknown as Palette;
    expect(derivePalette({ mode: 'dark', palette }).bad).toEqual(['primary']);
  });
});

// ── (e) The input step ───────────────────────────────────────────────────

describe('derivePalette (e): input is the one given colour that is stepped', () => {
  it("steps a soft field border to 3:1 and passes every other given colour through", () => {
    expect(contrast(rgba(ROSE_PINE_DAWN.input!), rgba(ROSE_PINE_DAWN.background!))).toBeCloseTo(1.48, 2);
    const { tokens } = derivePalette({ mode: 'light', palette: ROSE_PINE_DAWN });
    expect(ratio(tokens, 'input', 'background')).toBeGreaterThanOrEqual(3);
    const given = (c: string | undefined) => formatColour(rgba(c!));
    for (const f of UI_FIELDS.filter((f) => f !== 'input')) expect(tokens[f], f).toBe(given(ROSE_PINE_DAWN[f]));
    for (const s of STATUS) expect(tokens[`${s}Border`], s).toBe(given(ROSE_PINE_DAWN[s]));
    for (const n of NS) expect(tokens[`ns${n}Border`], n).toBe(given(ROSE_PINE_DAWN.namespaces![n.toLowerCase() as Namespace]));
  });

  it('leaves an input that already reaches 3:1 as given', () => {
    const palette = { background: '#ffffff', input: '#6b7280' };
    expect(contrast(rgba(palette.input), rgba(palette.background))).toBeGreaterThan(3);
    expect(derivePalette({ mode: 'light', palette }).tokens.input).toBe(palette.input);
  });

  it('writes a given colour in hex, whatever form it came in', () => {
    const { tokens } = derivePalette({ mode: 'light', palette: { primary: 'rgb(124 58 237)', ring: 'oklch(1 0 0)' } });
    expect(tokens.primary).toBe('#7c3aed');
    expect(tokens.ring).toBe('#ffffff');
  });
});

// ── (f) Low contrast ─────────────────────────────────────────────────────

describe('derivePalette (f): a given pair below its target is reported once', () => {
  it('reports mutedForeground on background at 4.0:1', () => {
    const palette = { background: '#ffffff', mutedForeground: '#7f7f7f' };
    expect(contrast(rgba(palette.mutedForeground), rgba(palette.background))).toBeCloseTo(4.0, 2);
    const { lowContrast } = derivePalette({ mode: 'light', palette });
    expect(lowContrast.filter((p) => p === 'mutedForeground on background')).toHaveLength(1);
    expect(new Set(lowContrast).size).toBe(lowContrast.length);
  });

  it('reports a pair once even below both of its targets (text 4.5:1 and the 3:1 dot)', () => {
    const palette = { background: '#ffffff', mutedForeground: '#a0a0a0' };
    expect(contrast(rgba(palette.mutedForeground), rgba(palette.background))).toBeLessThan(3);
    const { lowContrast } = derivePalette({ mode: 'light', palette });
    expect(lowContrast.filter((p) => p === 'mutedForeground on background')).toHaveLength(1);
  });

  it('reports the given pairs the spike measured below target in the Rosé Pine Dawn host', () => {
    const { lowContrast } = derivePalette({ mode: 'light', palette: ROSE_PINE_DAWN });
    expect(lowContrast).toEqual(expect.arrayContaining([
      'mutedForeground on background', 'mutedForeground on card', 'mutedForeground on muted', 'destructiveForeground on destructive',
    ]));
  });

  it('checks a translucent surface as it shows over the background, not as its colour alone', () => {
    // Taken as opaque, each wash would be white, and every text on muted or accent would miss.
    expect(derivePalette({ mode: 'dark', palette: TRANSLUCENT_HOST }).lowContrast).toEqual([]);
  });

  it('still reports a translucent surface that misses once laid over the background', () => {
    const palette = { background: '#ffffff', mutedForeground: '#737373', muted: 'rgb(0 0 0 / 30%)' };
    expect(contrast(rgba(palette.mutedForeground), painted(rgba(palette.muted), rgba(palette.background)))).toBeLessThan(4.5);
    expect(derivePalette({ mode: 'light', palette }).lowContrast).toContain('mutedForeground on muted');
  });

  it("steps status text for a translucent accent's hovered row as it shows, the same as for its solid copy", () => {
    const flat = formatColour(painted(rgba(TRANSLUCENT_HOST.accent!), rgba(TRANSLUCENT_HOST.background!)));
    const solid = derivePalette({ mode: 'dark', palette: { ...TRANSLUCENT_HOST, accent: flat } });
    expect(derivePalette({ mode: 'dark', palette: TRANSLUCENT_HOST }).tokens.warningForeground).toBe(solid.tokens.warningForeground);
  });

  it('never reports a computed colour: they are stepped instead', () => {
    const { tokens, lowContrast } = derivePalette({ mode: 'light', palette: ROSE_PINE_DAWN });
    expect(ratio(tokens, 'frameLabel', 'background')).toBeGreaterThanOrEqual(4.5);
    expect(lowContrast.filter((p) => /^(frame|edge|node|success|warning|info)/.test(p))).toEqual([]);
  });
});

// ── (g) The naming trap ──────────────────────────────────────────────────

/** How near the background a tint sits, in OKLab. */
const NEAR_BACKGROUND = 0.08;
const TINTS: Token[] = ['success', 'warning', 'info', 'diffAddedBg', 'diffRemovedBg', 'diffModifiedBg', ...NS.map((n) => `ns${n}Bg` as Token)];

describe('derivePalette (g): the status inputs are hues, not surfaces', () => {
  it('makes a given warning the border, and computes the warning surface as a tint', () => {
    const { tokens } = derivePalette({ mode: 'light', palette: { warning: '#e0a000' } });
    expect(tokens.warningBorder).toBe('#e0a000');
    const [tint, bg, hue] = [rgba(tokens.warning), rgba(tokens.background), rgba('#e0a000')];
    expect(oklabDistance(tint, bg)).toBeLessThan(NEAR_BACKGROUND);
    expect(oklabDistance(tint, hue)).toBeGreaterThan(4 * oklabDistance(tint, bg));
  });

  it('mixes every tint from the host background: on a slate canvas, near it and never darker', () => {
    const { tokens } = derivePalette({ mode: 'dark', palette: SLATE_HOST });
    const bg = rgba(tokens.background);
    for (const k of TINTS) {
      const tint = rgba(tokens[k]);
      expect(oklabDistance(tint, bg), k).toBeLessThan(NEAR_BACKGROUND);
      expect(oklabDistance(tint, bg), `${k} is still a tint`).toBeGreaterThan(0.02);
      expect(toOklab(tint)[0], k).toBeGreaterThanOrEqual(toOklab(bg)[0]);
    }
  });
});

// ── Purity ───────────────────────────────────────────────────────────────

describe('derivePalette is pure', () => {
  it('gives an identical result for the same theme, and does not touch its input', () => {
    const theme: Theme = Object.freeze({ mode: 'light', palette: Object.freeze({ ...ROSE_PINE_DAWN, namespaces: Object.freeze({ ...ROSE_PINE_DAWN.namespaces }) }) });
    expect(derivePalette(theme)).toEqual(derivePalette(theme));
  });
});
