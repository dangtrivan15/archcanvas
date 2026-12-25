// What a box holds on the host page as a whole: the claim that makes it the page's one box, and the fonts it adds.
// Both are made at a box's first mount, never on import.
import { FONT_FACES, setFontFileUrls } from '@/lib/fonts';

let claimed = false;
let fontsAdded = false;

/**
 * Makes the caller the page's one box. Returns the release, or null while another box holds the claim. Calling the
 * release again does nothing, so it never releases a later box's claim.
 */
export function claimPage(): (() => void) | null {
  if (claimed) return null;
  claimed = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    claimed = false;
  };
}

/** Each FONT_FACES entry's file, in its order. Literal `new URL`s, so a bundler copies the files and rewrites the paths. */
function fontUrls(): string[] {
  return [
    new URL('../../public/fonts/inter/InterVariable.woff2', import.meta.url).href,
    new URL('../../public/fonts/monaspace-argon/MonaspaceArgon-Regular.woff2', import.meta.url).href,
    new URL('../../public/fonts/monaspace-argon/MonaspaceArgon-Medium.woff2', import.meta.url).href,
  ];
}

/**
 * Adds the workbench's faces to the page's fonts, the first time a page has `document.fonts` and `FontFace`, and records
 * their files as the page's font files. They stay after the last box unmounts: a face is the page's, and its family
 * names are ArchCanvas's own.
 */
export function addFonts(): void {
  if (fontsAdded) return;
  const urls = fontUrls();
  // Export embeds the same files, so it never asks the host page for its /fonts/.
  setFontFileUrls(urls);
  if (typeof FontFace === 'undefined' || !document.fonts) return;
  fontsAdded = true;
  FONT_FACES.forEach((face, i) => {
    const source = `url(${urls[i]}) format('woff2')`;
    document.fonts.add(new FontFace(face.family, source, { display: 'swap', weight: face.weight, style: face.style }));
  });
}
