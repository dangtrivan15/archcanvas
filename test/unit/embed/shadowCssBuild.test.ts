// @vitest-environment node
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Plugin, type Rollup } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { shadowCss } from '@/embed/shadowCssPlugin';

// The real sheet: Vite's own build, Tailwind included, of `index.css?shadow`. Vitest itself runs no Tailwind, so
// this is the one place the unit suite sees what the shadow root will adopt.
const ROOT = join(__dirname, '..', '..', '..');

describe('index.css?shadow, built', () => {
  let dir = '';
  let sheet = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'archcanvas-shadow-'));
    const entry = join(dir, 'entry.js');
    writeFileSync(entry, `import s from ${JSON.stringify(`${join(ROOT, 'src-web', 'index.css')}?shadow`)};\nexport default s;\n`);
    const result = await build({
      configFile: false,
      root: ROOT,
      logLevel: 'silent',
      publicDir: false,
      plugins: [tailwindcss(), shadowCss()],
      resolve: { alias: { '@': join(ROOT, 'src-web') } },
      build: { write: false, outDir: join(dir, 'out'), emptyOutDir: false, lib: { entry, formats: ['cjs'], fileName: 'sheet' } },
    });
    const chunk = (Array.isArray(result) ? result : [result as Rollup.RollupOutput])
      .flatMap((r) => r.output)
      .find((o): o is Rollup.OutputChunk => o.type === 'chunk');
    if (!chunk) throw new Error('the build emitted no chunk');
    const module: { exports: unknown } = { exports: {} };
    new Function('module', 'exports', chunk.code)(module, module.exports);
    sheet = module.exports as string;
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('is a sheet', () => {
    expect(typeof sheet).toBe('string');
    expect(sheet.length).toBeGreaterThan(10_000);
  });

  it('holds no @property, @font-face or :root', () => {
    expect(sheet).not.toMatch(/@property|@font-face|:root/);
  });

  it('holds no rem or viewport unit in a value', () => {
    // Tailwind's arbitrary-value class names (`.max-w-\[28rem\]`) keep their own text: the element's class says 28rem.
    const values = sheet.replace(/\\\[[^\]]*\\\]/g, '');
    expect(values).not.toMatch(/\d+(\.\d+)?rem\b/);
    expect(values).not.toMatch(/\dv(h|w)\b/);
  });

  it('un-gates the fallback, once', () => {
    expect(sheet.split('@supports (display').length - 1).toBe(1);
  });

  it('holds the wall', () => {
    expect(sheet).toMatch(/\.ac-root\s*\{[^}]*container-type:\s*size/);
  });

  it('resets what it reads but never sets on its root', () => {
    const reset = /\.ac-root\s*\{([^{}]*)\}\s*$/.exec(sheet)?.[1] ?? '';
    const names = [...reset.matchAll(/(--[\w-]+)\s*:\s*initial/g)].map((m) => m[1]);
    expect(names).toEqual(expect.arrayContaining(['--node-instance-bg', '--xy-edge-stroke']));
    // Read only in `@container style(--_open: 1)` (nodeShapes.css), not through var().
    expect(names).toContain('--_open');
    expect(names).not.toContain('--color-background');
    expect(names).not.toContain('--tw-border-style');
  });

  it('declares each custom property it declares on :host (the :root rules) on .ac-root too', () => {
    /** A selector list's selectors, split at its top-level commas. */
    const selectors = (list: string) => {
      const out: string[] = [];
      let depth = 0;
      let from = 0;
      for (let i = 0; i < list.length; i++) {
        if ('(['.includes(list[i])) depth++;
        else if (')]'.includes(list[i])) depth--;
        else if (list[i] === ',' && depth === 0) {
          out.push(list.slice(from, i).trim());
          from = i + 1;
        }
      }
      return [...out, list.slice(from).trim()];
    };
    // The minified sheet's innermost rules, each as its selector list and the custom properties it declares.
    const declaredOn = (selector: string) => {
      const names = new Set<string>();
      for (const [, prelude, body] of sheet.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
        if (!selectors(prelude).includes(selector)) continue;
        for (const d of body.split(';')) if (d.trim().startsWith('--')) names.add(d.slice(0, d.indexOf(':')).trim());
      }
      return names;
    };
    const onHost = declaredOn(':host');
    // Tailwind's theme (--spacing, --radius-*, --text-*, --font-sans) and index.css's own.
    expect(onHost.size).toBeGreaterThan(90);
    expect([...onHost]).toEqual(expect.arrayContaining(['--spacing', '--radius-md', '--text-sm', '--font-sans', '--color-background']));
    const onBox = declaredOn('.ac-root');
    expect([...onHost].filter((name) => !onBox.has(name))).toEqual([]);
  });

  it('declares --_name-fade: 0px on *', () => {
    expect(sheet).toMatch(/(?:^|[{};])\s*\*\s*(?:,[^{}]*)?\{[^{}]*--_name-fade:\s*0px/);
  });
});

describe('shadowCss()', () => {
  type Transform = (code: string, id: string) => { code: string } | null;
  const rewrite = shadowCss().find((p) => p.enforce === 'post') as Plugin & { transform: Transform };

  it('rewrites only a ?shadow id', () => {
    expect(rewrite.transform('export default "a{}"', '/x/a.css?inline')).toBeNull();
  });

  it('fails loudly on anything but Vite’s inline CSS module', () => {
    for (const code of ['const s = "a{}"; export default s', 'export default "a{}";', 'export default 1', '']) {
      expect(() => rewrite.transform(code, '/x/a.css?inline&shadow'), code).toThrow(/export default/);
    }
  });
});
