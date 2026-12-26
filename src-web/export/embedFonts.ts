/**
 * The `@font-face` rules an exported SVG carries.
 *
 * An exported SVG is opened on its own, where the page's font files are out of reach. This module builds the rules
 * as text, with each face's file as a base64 `data:` URL: a face the page already loads from a `data:` URL (a box)
 * is used as it is, any other is fetched and encoded. The text goes into the SVG's own markup (`buildSvgString`),
 * never onto the live page, so exporting attaches no `<style>` to it.
 *
 * The faces and family names come from `lib/fonts.ts`, and so do the files: the ones
 * the page loads its faces from, which in a box are the box's own bundled files.
 */

import { FONT_FACES, fontFileUrls } from '../lib/fonts';

/**
 * Fetch a font file and return it as a base64 data URL.
 * Returns null if the fetch fails (font embedding is best-effort).
 */
async function fetchFontAsBase64(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64 = btoa(binary);
    return `data:font/woff2;base64,${base64}`;
  } catch {
    return null;
  }
}

/**
 * The `@font-face` rules for every project font, as CSS text; empty when none could be read.
 *
 * Fetches run concurrently. A face that fails is left out, so the export still works, with fallback fonts for it.
 */
export async function fontFaceCss(): Promise<string> {
  const urls = fontFileUrls();
  const results = await Promise.all(
    FONT_FACES.map(async (spec, i) => {
      const dataUrl = urls[i].startsWith('data:') ? urls[i] : await fetchFontAsBase64(urls[i]);
      if (!dataUrl) return null;
      return `@font-face {
  font-family: '${spec.family}';
  font-style: ${spec.style};
  font-weight: ${spec.weight};
  font-display: swap;
  src: url('${dataUrl}') format('woff2');
}`;
    }),
  );
  return results.filter(Boolean).join('\n');
}
