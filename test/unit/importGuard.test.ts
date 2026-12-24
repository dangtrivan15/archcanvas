import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Importing a workbench module must not put CSS on the page. The workbench's styles come in through one stylesheet,
// `index.css`, which only `main.tsx` imports; a host gets the same sheet by its own route.
const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src-web');

// Any import of a `.css` module: side-effect, default or named, and query forms (`?inline`, `?raw`, `?url`).
const CSS_IMPORT = /\bimport\s*(?:[^'"`;]*?\bfrom\s*)?\(?\s*['"`][^'"`]*\.css(?:\?[^'"`]*)?['"`]/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
const rel = (f: string) => relative(ROOT, f).split('\\').join('/');

describe('CSS imports', () => {
  it('the matcher catches every import form', () => {
    for (const line of [
      "import './a.css';",
      'import "./a.css"',
      "import sheet from './a.css?inline';",
      "import url from './a.css?url'",
      "import { x } from './a.css?raw'",
      "import('./a.css')",
    ]) {
      expect(CSS_IMPORT.test(line), line).toBe(true);
    }
    expect(CSS_IMPORT.test("import { a } from './a.ts'")).toBe(false);
  });

  it('only main.tsx imports a .css module, and only ./index.css', () => {
    const found = sources(SRC).flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .filter((line) => CSS_IMPORT.test(line))
        .map((line) => `${rel(f)}: ${line.trim()}`),
    );
    expect(found).toEqual(['src-web/main.tsx: import "./index.css";']);
  });

  it('index.css starts with the four component stylesheets, in order', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8');
    const first = [...css.matchAll(/^@import\s+[^;]+;/gm)].slice(0, 4).map((m) => m[0]);
    expect(first).toEqual([
      '@import "./components/nodes/nodeShapes.css";',
      '@import "./components/nodes/zoneFrame.css";',
      '@import "./components/edges/EdgeRenderer.css";',
      '@import "./components/canvas/CanvasKey.css";',
    ]);
    expect(css.trimStart().startsWith(first[0])).toBe(true);
  });
});

// The website installs its settings port before its theme starts: installing seeds the theme store, and a theme
// that was already started would save that seeding over the stored value.
describe('main.tsx start order', () => {
  it('installSettings( comes before startWebsiteTheme(', () => {
    const body = readFileSync(join(SRC, 'main.tsx'), 'utf8').replace(/^import .*$/gm, '');
    const install = body.indexOf('installSettings(');
    const start = body.indexOf('startWebsiteTheme(');
    expect(install, 'installSettings( is called').toBeGreaterThanOrEqual(0);
    expect(start, 'startWebsiteTheme( is called').toBeGreaterThanOrEqual(0);
    expect(install).toBeLessThan(start);
  });
});
