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
