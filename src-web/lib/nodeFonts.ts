import { FONT_FAMILY } from './fonts';
import { settleWithin } from './settleWithin';

/**
 * The faces the canvas's node text is set in: names and labels (the sans family, one variable face
 * for every weight) and type keys and argument values (the code family, regular weight). Both are web fonts
 * shown with `font-display: swap`, so text drawn before they load is measured in a fallback font.
 */
export const NODE_FONTS = [`400 16px "${FONT_FAMILY.sans}"`, `400 16px "${FONT_FAMILY.mono}"`];

/** How long opening a project waits for the node fonts; after that it opens with whatever has loaded. */
export const NODE_FONT_WAIT_MS = 2000;

/**
 * Loads the node fonts, settling once they have loaded, failed, or NODE_FONT_WAIT_MS has passed.
 *
 * `document.fonts.load` starts each face's download itself and settles only when it has finished.
 * `document.fonts.ready` would not do: a face no text has used yet isn't loading at all, so before
 * the canvas draws its first node `ready` has nothing to wait for and resolves at once.
 */
export function loadNodeFonts(): Promise<void> {
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  if (!fonts?.load) return Promise.resolve();
  const loads = Promise.all(NODE_FONTS.map((font) => fonts.load(font)));
  return settleWithin(loads, NODE_FONT_WAIT_MS);
}
