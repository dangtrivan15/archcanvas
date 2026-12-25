import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FONT_FACES } from '@/lib/fonts';
import { derivePalette } from '@/core/theme/derive';
import { camelToKebab } from '@/core/theme/applyTheme';
import { applyEmbedTheme, followLayoutSizing } from '@/embed/embedTheme';
import { useThemeStore } from '@/store/themeStore';
import type { Theme } from '@/embed/contract';

const ROOT = join(__dirname, '..', '..', '..');

/** A fresh copy of page.ts: its claim and its fonts are module state, kept for the page's life. */
const freshPage = async () => {
  vi.resetModules();
  return import('@/embed/page');
};

describe('claimPage', () => {
  it('is taken once; a second take is refused until the first is released; a double release is harmless', async () => {
    const { claimPage } = await freshPage();
    const release = claimPage();
    expect(release).toBeTypeOf('function');
    expect(claimPage()).toBeNull();

    release!();
    const again = claimPage();
    expect(again).toBeTypeOf('function');

    // The first claim's release, called again, leaves the new claim held.
    release!();
    expect(claimPage()).toBeNull();

    again!();
    again!();
    const third = claimPage();
    expect(third).toBeTypeOf('function');
    expect(claimPage()).toBeNull();
    third!();
  });
});

describe('addFonts', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, 'fonts');
  });

  it('adds one face per FONT_FACES entry to document.fonts, once', async () => {
    const made: { family: string; source: string; descriptors: FontFaceDescriptors }[] = [];
    class FakeFontFace {
      constructor(family: string, source: string, descriptors: FontFaceDescriptors) {
        made.push({ family, source, descriptors });
      }
    }
    const added: unknown[] = [];
    vi.stubGlobal('FontFace', FakeFontFace);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add: (face: unknown) => void added.push(face) } });

    const { addFonts } = await freshPage();
    // Importing adds nothing.
    expect(added).toEqual([]);
    addFonts();

    expect(added).toHaveLength(FONT_FACES.length);
    expect(added.every((f) => f instanceof FakeFontFace)).toBe(true);
    expect(made.map((m) => m.family)).toEqual(FONT_FACES.map((f) => f.family));
    expect(made.map((m) => m.descriptors)).toEqual(FONT_FACES.map((f) => ({ display: 'swap', weight: f.weight, style: f.style })));
    made.forEach((m, i) => {
      const name = FONT_FACES[i].url.split('/').at(-1)!;
      const url = /^url\((.+)\) format\('woff2'\)$/.exec(m.source)?.[1];
      expect(url, m.source).toBeDefined();
      expect(url!.endsWith(name), url).toBe(true);
    });

    addFonts();
    expect(added).toHaveLength(FONT_FACES.length);
  });

  it('does nothing where the page has no document.fonts or FontFace, and adds them once they are there', async () => {
    const { addFonts } = await freshPage();
    expect((document as { fonts?: unknown }).fonts).toBeUndefined();
    expect(() => addFonts()).not.toThrow();

    const added: unknown[] = [];
    vi.stubGlobal('FontFace', class {});
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add: (face: unknown) => void added.push(face) } });
    addFonts();
    expect(added).toHaveLength(FONT_FACES.length);
  });

  it('records the files it loads the faces from, so export embeds those and never the public paths', async () => {
    const sources: string[] = [];
    vi.stubGlobal('FontFace', class {
      constructor(_family: string, source: string) {
        sources.push(/^url\((.+)\) format\('woff2'\)$/.exec(source)![1]);
      }
    });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add: () => {} } });
    const { addFonts } = await freshPage();
    const { fontFileUrls } = await import('@/lib/fonts');
    // Before a box adds its faces, the page's files are the website's.
    expect(fontFileUrls()).toEqual(FONT_FACES.map((f) => f.url));

    addFonts();

    expect(sources).toHaveLength(FONT_FACES.length);
    expect(fontFileUrls()).toEqual(sources);
    expect(fontFileUrls()).not.toEqual(FONT_FACES.map((f) => f.url));
  });

  it("names each face's file by a literal path Vite bundles, and the paths are FONT_FACES'", () => {
    const source = readFileSync(join(ROOT, 'src-web/embed/page.ts'), 'utf8');
    const literals = [...source.matchAll(/new URL\(\s*'\.\.\/\.\.\/public(\/fonts\/[^']+)',\s*import\.meta\.url\s*\)\.href/g)].map((m) => m[1]);
    expect(literals).toEqual(FONT_FACES.map((f) => f.url));
  });
});

describe('applyEmbedTheme', () => {
  const htmlBefore = () => ({
    attributes: [...document.documentElement.attributes].map((a) => `${a.name}=${a.value}`),
    style: document.documentElement.style.cssText,
  });

  it.each<[string, Theme | undefined]>([
    ['no theme (light, built in)', undefined],
    ['a dark host palette', { mode: 'dark', palette: { primary: '#ff0000', background: '#101010' } }],
  ])('puts data-mode, color-scheme and every derived colour on the element, and leaves <html> alone: %s', (_, theme) => {
    const before = htmlBefore();
    const el = document.createElement('div');
    const d = applyEmbedTheme(el, theme);
    const expected = derivePalette(theme ?? { mode: 'light' });
    expect(d).toEqual(expected);

    const mode = theme?.mode ?? 'light';
    expect(el.dataset.mode).toBe(mode);
    expect(el.style.colorScheme).toBe(mode);
    const tokens = Object.entries(expected.tokens);
    expect(tokens).toHaveLength(69);
    for (const [key, value] of tokens) expect(el.style.getPropertyValue(`--color-${camelToKebab(key)}`), key).toBe(value);
    // A font size is the wall's, never set inline.
    expect(el.style.fontSize).toBe('');
    expect(htmlBefore()).toEqual(before);
  });
});

describe('followLayoutSizing', () => {
  const initial = useThemeStore.getState();
  beforeEach(() => useThemeStore.setState(initial, true));
  afterEach(() => useThemeStore.setState(initial, true));

  it("puts the store's sizing on the element now and as it changes, until stopped", () => {
    const el = document.createElement('div');
    const stop = followLayoutSizing(el);
    expect(el.style.getPropertyValue('--toolbar-button-size')).toBe('36px');
    expect(el.style.getPropertyValue('--node-text-scale')).toBe('1');

    useThemeStore.getState().applyLayoutProfile('spacious');
    expect(el.style.getPropertyValue('--toolbar-button-size')).toBe('44px');
    useThemeStore.getState().applyLayoutProfile('compact');
    expect(el.style.getPropertyValue('--toolbar-button-size')).toBe('36px');
    expect(el.style.getPropertyValue('--node-text-scale')).toBe('0.833');

    stop();
    useThemeStore.getState().applyLayoutProfile('spacious');
    expect(el.style.getPropertyValue('--toolbar-button-size')).toBe('36px');
    expect(el.style.getPropertyValue('--node-text-scale')).toBe('0.833');
  });
});
