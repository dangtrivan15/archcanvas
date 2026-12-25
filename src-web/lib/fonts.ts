/**
 * The workbench's font families and faces, in one place.
 *
 * The family names carry an `ArchCanvas` prefix so a host page's own `Inter` never merges with ours. The faces
 * are the same files the website has always served. `index.css`'s `@font-face` rules load these faces on the
 * website, and `test/unit/fonts.test.ts` keeps the two equal.
 */
export const FONT_FAMILY = {
  sans: 'ArchCanvas Inter',
  mono: 'ArchCanvas Monaspace Argon',
} as const;

export interface FontFaceSpec {
  family: string;
  weight: string;
  style: 'normal';
  /** Relative to the public directory. */
  url: string;
}

export const FONT_FACES: readonly FontFaceSpec[] = [
  { family: FONT_FAMILY.sans, weight: '100 700', style: 'normal', url: '/fonts/inter/InterVariable.woff2' },
  { family: FONT_FAMILY.mono, weight: '400', style: 'normal', url: '/fonts/monaspace-argon/MonaspaceArgon-Regular.woff2' },
  { family: FONT_FAMILY.mono, weight: '500', style: 'normal', url: '/fonts/monaspace-argon/MonaspaceArgon-Medium.woff2' },
];

let recorded: readonly string[] | undefined;

/**
 * Each FONT_FACES entry's file, in order, as this page loads it: the public paths on the website, or the files a box
 * bundled once it has added its faces. Export embeds these, so it fetches only what the page itself loads.
 */
export function fontFileUrls(): readonly string[] {
  return recorded ?? FONT_FACES.map((face) => face.url);
}

/** Records the files a box loads the FONT_FACES entries from, one per entry, in order. */
export function setFontFileUrls(urls: readonly string[]): void {
  recorded = urls;
}
