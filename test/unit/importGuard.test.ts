import { describe, it, expect, vi } from 'vitest';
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

// Importing any module of the tree, `main.tsx` apart, changes nothing on the page. A host that imports the workbench
// gets its listeners, globals, styles and stored values only from the starts it calls.
//
// A dependency that does something at import is imported before the snapshot, so only our own modules are judged.
// Each entry names why, and the test fails if the entry no longer does anything.
const WARM_UPS: { pkg: string; reason: string }[] = [
  { pkg: 'react-remove-scroll', reason: 'feature-detects passive listeners with a throwaway window listener' },
  { pkg: 'zod', reason: 'puts its schema registry on the global object' },
];

// A module happy-dom cannot import. Each entry names why, and the test fails if it imports after all.
const CANNOT_IMPORT: { module: string; reason: string }[] = [];

describe('importing a module touches nothing on the page', () => {
  const modules = import.meta.glob(['/src-web/**/*.{ts,tsx}', '!/src-web/main.tsx', '!/src-web/**/*.d.ts']);
  const names = Object.keys(modules);

  const snapshot = () => ({
    globals: Object.getOwnPropertyNames(window).sort(),
    html: {
      attributes: Object.fromEntries([...document.documentElement.attributes].map((a) => [a.name, a.value])),
      style: document.documentElement.style.cssText,
    },
    head: document.head.innerHTML,
    body: {
      attributes: Object.fromEntries([...document.body.attributes].map((a) => [a.name, a.value])),
      html: document.body.innerHTML,
    },
    storage: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((k) => [k, localStorage.getItem(k)])),
  });

  function spies() {
    const list: [string, ReturnType<typeof vi.spyOn>][] = [
      ['window.addEventListener', vi.spyOn(window, 'addEventListener')],
      ['document.addEventListener', vi.spyOn(document, 'addEventListener')],
      ['window.matchMedia', vi.spyOn(window, 'matchMedia')],
      ['localStorage.getItem', vi.spyOn(localStorage, 'getItem')],
      ['localStorage.setItem', vi.spyOn(localStorage, 'setItem')],
      ['localStorage.removeItem', vi.spyOn(localStorage, 'removeItem')],
      ['window.setInterval', vi.spyOn(window, 'setInterval')],
    ];
    if (navigator.serviceWorker) list.push(['serviceWorker.register', vi.spyOn(navigator.serviceWorker, 'register')]);
    return list;
  }

  const calls = (list: ReturnType<typeof spies>) =>
    list.flatMap(([n, s]) => s.mock.calls.map((args: unknown[]) => `${n}(${String(args[0])})`));

  it('the set of modules is the whole tree', () => {
    expect(names.length).toBeGreaterThan(300);
    for (const m of ['store/uiStore.ts', 'store/themeStore.ts', 'store/connectivityStore.ts', 'shell/windowHooks.ts', 'shell/serviceWorker.ts']) {
      expect(names, m).toContain(`/src-web/${m}`);
    }
  });

  it.each(WARM_UPS)('warm-up $pkg still does something at import ($reason)', async ({ pkg }) => {
    const before = snapshot();
    const list = spies();
    try {
      await import(/* @vite-ignore */ pkg);
      expect(calls(list).length > 0 || JSON.stringify(snapshot()) !== JSON.stringify(before)).toBe(true);
    } finally {
      list.forEach(([, s]) => s.mockRestore());
    }
  });

  it.each(CANNOT_IMPORT)('$module still cannot be imported ($reason)', async ({ module }) => {
    await expect(modules[module]()).rejects.toThrow();
  });

  it('every module imports, and the page is unchanged', async () => {
    for (const w of WARM_UPS) await import(/* @vite-ignore */ w.pkg);
    const skip = new Set(CANNOT_IMPORT.map((c) => c.module));
    const before = snapshot();
    const list = spies();
    let failures: string[] = [];
    let made: string[] = [];
    try {
      const results = await Promise.allSettled(names.filter((n) => !skip.has(n)).map((n) => modules[n]()));
      failures = results.flatMap((r, i) => (r.status === 'rejected' ? [`${names[i]}: ${String(r.reason).slice(0, 200)}`] : []));
    } finally {
      made = calls(list);
      list.forEach(([, s]) => s.mockRestore());
    }
    expect(failures, 'modules that failed to import').toEqual([]);
    expect(made, 'calls made at import').toEqual([]);
    expect(snapshot()).toEqual(before);
  }, 120_000);
});
