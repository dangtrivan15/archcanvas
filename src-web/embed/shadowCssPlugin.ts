// The `?shadow` import: `<file>.css?shadow` is that stylesheet as one string, compiled by Vite's own CSS pipeline
// (Tailwind included) and then rewritten by toShadowCss for a shadow root. Vite loads this from a config file, where
// the `@` alias doesn't exist: imports are relative.
import type { Plugin } from 'vite';
import { toShadowCss } from './shadowCss';

const QUERY = '?shadow';
const SHADOW_ID = /[?&]shadow\b/;
/** What Vite 7's css-post makes of an `?inline` stylesheet, in serve and build alike: `export default "<css>"`. */
const INLINE_EXPORT = 'export default ';
const PASS_THROUGH_ID = '\0archcanvas-shadow-css';

/**
 * Two plugins, since one can't be both `pre` and `post`: the first re-requests `x.css?shadow` as Vite's inline
 * CSS, the second rewrites the string Vite emits for it.
 *
 * `passThrough` makes every `?shadow` import an empty sheet, for vitest, which runs no Tailwind.
 */
export function shadowCss(opts: { passThrough?: boolean } = {}): Plugin[] {
  if (opts.passThrough) {
    return [
      {
        name: 'archcanvas-shadow-css:pass-through',
        enforce: 'pre',
        resolveId: (source) => (source.endsWith(QUERY) ? PASS_THROUGH_ID : null),
        load: (id) => (id === PASS_THROUGH_ID ? 'export default ""' : null),
      },
    ];
  }
  return [
    {
      name: 'archcanvas-shadow-css:resolve',
      enforce: 'pre',
      async resolveId(source, importer, options) {
        if (!source.endsWith(QUERY)) return null;
        const resolved = await this.resolve(source.slice(0, -QUERY.length), importer, { ...options, skipSelf: true });
        if (!resolved) return null;
        return `${resolved.id}${resolved.id.includes('?') ? '&' : '?'}inline&shadow`;
      },
    },
    {
      name: 'archcanvas-shadow-css:rewrite',
      enforce: 'post',
      transform(code, id) {
        if (!SHADOW_ID.test(id)) return null;
        return { code: `${INLINE_EXPORT}${JSON.stringify(toShadowCss(inlineCss(code, id)))}`, map: { mappings: '' } };
      },
    },
  ];
}

/** The CSS in Vite's inline module. Throws on any other shape, so a change in Vite fails the build. */
function inlineCss(code: string, id: string): string {
  const fail = () => new Error(`shadowCss: expected Vite's inline CSS module, export default "<css>", for ${id}`);
  if (!code.startsWith(INLINE_EXPORT)) throw fail();
  let css: unknown;
  try {
    css = JSON.parse(code.slice(INLINE_EXPORT.length));
  } catch {
    throw fail();
  }
  if (typeof css !== 'string') throw fail();
  return css;
}
