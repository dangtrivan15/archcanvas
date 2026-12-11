// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Tailwind's own palette (`text-gray-700`, `bg-sky-500/15`, `bg-white/80`…) and literal colours
// (`bg-[#fff]`) ignore the active theme palette and light/dark mode. Text drawn at reduced alpha
// (`text-muted-foreground/60`) silently drops below the 4.5:1 every token text pair is tuned to.
// Source colours itself with the semantic tokens instead.

const SRC = fileURLToPath(new URL('../../../src-web', import.meta.url));

// A variant chain: `hover:`, `dark:`, `data-[state=active]:`, `placeholder:`…
const VARIANTS = String.raw`((?:[a-z-]+(?:-\[[^\]]*\])?:)*)`;
// Every utility that takes a colour. `border-l`, `ring-offset`, `text-shadow`… are listed on their
// own: the colour follows the longer prefix.
const UTILITIES = String.raw`(bg|text|border(?:-[xytrblse])?|ring-offset|ring|inset-ring|inset-shadow|drop-shadow|text-shadow|shadow|fill|stroke|outline|divide|from|via|to|decoration|placeholder|accent|caret)`;
// Tailwind's palette, including the four colours Tailwind 4.2 added (mauve, olive, mist, taupe).
const PALETTE = String.raw`(white|black|gray|slate|zinc|neutral|stone|mauve|olive|mist|taupe|blue|red|green|yellow|amber|orange|purple|indigo|emerald|teal|sky|rose|pink|violet|lime|cyan|fuchsia)`;
const ALPHA = String.raw`(?:\/(?:\d+|\[[^\]]+\]))?`;

const RAW = new RegExp(String.raw`(?<![\w-])${VARIANTS}${UTILITIES}-${PALETTE}(?:-(\d{2,3}))?${ALPHA}(?![\w-])`, 'g');
// An arbitrary value holding a literal colour: `bg-[#ff0000]`, `border-[rgb(1,2,3)]`, `shadow-[0_0_0_1px_#000]`.
const ARBITRARY = new RegExp(
  String.raw`(?<![\w-])${VARIANTS}${UTILITIES}-\[[^\]]*?(?:#[0-9a-fA-F]{3,8}(?![\w-])|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\()[^\]]*\]${ALPHA}(?![\w-])`,
  'g',
);
// A text colour at reduced alpha. `text-sm/6` (font size / line height) is not a colour, and
// `text-shadow-*` is a shadow.
const TEXT_ALPHA = new RegExp(
  String.raw`(?<![\w-])${VARIANTS}(text|placeholder)-(?!(?:xs|sm|base|lg|xl|[2-9]xl)\/|shadow-)[a-z][\w-]*\/(?:\d+|\[[^\]]+\])(?![\w-])`,
  'g',
);

const ALLOWED = new Set([
  // Modal scrims are intentionally black in both modes.
  'bg-black/40',
  'bg-black/50',
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function rawClassesIn(source: string): string[] {
  // A class two patterns both match (`text-red-500/50`) is reported once.
  const byPosition = new Map<number, string>();
  for (const pattern of [RAW, ARBITRARY, TEXT_ALPHA]) {
    for (const m of source.matchAll(pattern)) byPosition.set(m.index, m[0]);
  }
  return [...byPosition]
    .sort(([a], [b]) => a - b)
    .map(([, cls]) => cls)
    .filter((cls) => !ALLOWED.has(cls));
}

describe('no raw palette classes in source', () => {
  it('recognises raw palette classes, with their variants, and passes token classes', () => {
    expect(rawClassesIn('text-gray-700 dark:text-gray-300 hover:bg-sky-500/25 bg-white/80 ring-blue-500')).toEqual([
      'text-gray-700',
      'dark:text-gray-300',
      'hover:bg-sky-500/25',
      'bg-white/80',
      'ring-blue-500',
    ]);
    expect(rawClassesIn('data-[state=active]:border-blue-500')).toEqual(['data-[state=active]:border-blue-500']);
    expect(
      rawClassesIn(
        'text-foreground bg-destructive/10 border-warning-border bg-success text-info-foreground hover:bg-foreground/10 bg-black/50',
      ),
    ).toEqual([]);
  });

  it('recognises palette colours on side borders, offsets, inset rings and shadows', () => {
    expect(
      rawClassesIn(
        'border-l-red-500 border-t-gray-200 border-x-blue-500/50 border-s-sky-500 ring-offset-white inset-ring-red-500 inset-shadow-black/10 drop-shadow-gray-900 text-shadow-blue-500/50',
      ),
    ).toEqual([
      'border-l-red-500',
      'border-t-gray-200',
      'border-x-blue-500/50',
      'border-s-sky-500',
      'ring-offset-white',
      'inset-ring-red-500',
      'inset-shadow-black/10',
      'drop-shadow-gray-900',
      'text-shadow-blue-500/50',
    ]);
  });

  it("recognises Tailwind 4.2's mauve, olive, mist and taupe", () => {
    expect(rawClassesIn('bg-mauve-500 text-olive-700 border-mist-200 ring-taupe-400/30')).toEqual([
      'bg-mauve-500',
      'text-olive-700',
      'border-mist-200',
      'ring-taupe-400/30',
    ]);
  });

  it('recognises literal colours in arbitrary values', () => {
    expect(
      rawClassesIn(
        'bg-[#ff0000] text-[#fff] border-[rgb(1,2,3)] shadow-[0_0_0_1px_#000] fill-[oklch(0.5_0.1_200)] hover:bg-[hsl(0_0%_100%)]/50',
      ),
    ).toEqual([
      'bg-[#ff0000]',
      'text-[#fff]',
      'border-[rgb(1,2,3)]',
      'shadow-[0_0_0_1px_#000]',
      'fill-[oklch(0.5_0.1_200)]',
      'hover:bg-[hsl(0_0%_100%)]/50',
    ]);
  });

  it('recognises text colours at reduced alpha', () => {
    expect(
      rawClassesIn(
        'text-muted-foreground/60 hover:text-foreground/80 placeholder:text-muted-foreground/50 text-accent-foreground/[0.6] text-red-500/50',
      ),
    ).toEqual([
      'text-muted-foreground/60',
      'hover:text-foreground/80',
      'placeholder:text-muted-foreground/50',
      'text-accent-foreground/[0.6]',
      'text-red-500/50',
    ]);
  });

  it('passes token classes, sizes and arbitrary values that hold no colour', () => {
    expect(
      rawClassesIn(
        'text-sm/6 text-xs/5 text-[10px] text-shadow-foreground/50 bg-primary/90 border-input ring-ring ring-offset-card inset-ring-primary shadow-lg drop-shadow-md text-shadow-sm bg-[var(--color-muted)] shadow-[0_0_0_1px_var(--color-ring)] text-muted-foreground',
      ),
    ).toEqual([]);
  });

  it('every source file uses semantic colour tokens', () => {
    const files = sourceFiles(SRC);
    expect(files.some((file) => file.endsWith('App.tsx'))).toBe(true);
    expect(files.some((file) => file.endsWith('.ts'))).toBe(true);

    const found = files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => rawClassesIn(line).map((cls) => `${relative(SRC, file)}:${i + 1} ${cls}`)),
    );

    expect(
      found,
      'Raw Tailwind palette classes and literal colours ignore the active palette and mode, and text at reduced ' +
        'alpha drops below 4.5:1. Use a semantic colour token from src-web/core/theme/types.ts at full strength ' +
        `instead (text-foreground, text-muted-foreground, bg-warning, text-destructive…):\n${found.join('\n')}`,
    ).toEqual([]);
  });
});
