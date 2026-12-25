import { describe, it, expect } from 'vitest';
import { contrast, formatColour, mixSrgb, oklabDistance, parseColour, type Rgba } from '@/core/theme/colour';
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
    nsNetworkBg: 'purple-950 is far more saturated than its purple-400 hue mixed into black can be',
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

const THEMES: [string, Theme][] = [
  ...palettes.flatMap((p) => MODES.map((mode): [string, Theme] => [`${p.name} ${mode}`, { mode, palette: builtinInputs(p, mode) }])),
  ['the Rosé Pine Dawn host', { mode: 'light', palette: ROSE_PINE_DAWN }],
  ['the corporate blue host', { mode: 'light', palette: CORPORATE_BLUE }],
];

describe('derivePalette (b): every computed colour reaches its contrast target', () => {
  for (const [name, theme] of THEMES) {
    for (const [fg, bg, min] of TARGETS) {
      it(`${name}: ${fg} on ${bg} ≥ ${min}`, () => {
        expect(ratio(derivePalette(theme).tokens, fg, bg)).toBeGreaterThanOrEqual(min);
      });
    }
  }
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

  it('never reports a computed colour: they are stepped instead', () => {
    const { tokens, lowContrast } = derivePalette({ mode: 'light', palette: ROSE_PINE_DAWN });
    expect(ratio(tokens, 'frameLabel', 'background')).toBeGreaterThanOrEqual(4.5);
    expect(lowContrast.filter((p) => /^(frame|edge|node|success|warning|info)/.test(p))).toEqual([]);
  });
});

// ── (g) The naming trap ──────────────────────────────────────────────────

describe('derivePalette (g): the status inputs are hues, not surfaces', () => {
  it('makes a given warning the border, and computes the warning surface as a tint', () => {
    const { tokens } = derivePalette({ mode: 'light', palette: { warning: '#e0a000' } });
    expect(tokens.warningBorder).toBe('#e0a000');
    const [tint, bg, hue] = [rgba(tokens.warning), rgba(tokens.background), rgba('#e0a000')];
    expect(oklabDistance(tint, bg)).toBeLessThan(0.08);
    expect(oklabDistance(tint, hue)).toBeGreaterThan(4 * oklabDistance(tint, bg));
  });
});

// ── Purity ───────────────────────────────────────────────────────────────

describe('derivePalette is pure', () => {
  it('gives an identical result for the same theme, and does not touch its input', () => {
    const theme: Theme = Object.freeze({ mode: 'light', palette: Object.freeze({ ...ROSE_PINE_DAWN, namespaces: Object.freeze({ ...ROSE_PINE_DAWN.namespaces }) }) });
    expect(derivePalette(theme)).toEqual(derivePalette(theme));
  });
});
