// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FONT_FACES, FONT_FAMILY } from '@/lib/fonts';

const ROOT = join(__dirname, '..', '..');
const INDEX_CSS = readFileSync(join(ROOT, 'src-web/index.css'), 'utf8');

const cssFaces = [...INDEX_CSS.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
  family: /font-family:\s*['"]([^'"]+)['"]/.exec(body)?.[1],
  style: /font-style:\s*([^;]+);/.exec(body)?.[1].trim(),
  weight: /font-weight:\s*([^;]+);/.exec(body)?.[1].trim(),
  url: /src:\s*url\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(body)?.[1],
}));

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [],
  );
}

// A bare family name: `Inter` or `Monaspace Argon` not preceded by our prefix.
const BARE = /font-family[\w-]*:[^;}]*?(?<!ArchCanvas )(?:Inter|Monaspace Argon)\b/;
const bareFamily = (css: string) => BARE.test(css.split(`'${FONT_FAMILY.sans}'`).join('').split(`'${FONT_FAMILY.mono}'`).join(''));

describe('FONT_FACES', () => {
  it('equals the @font-face rules in index.css, in order', () => {
    expect(cssFaces).toHaveLength(FONT_FACES.length);
    FONT_FACES.forEach((face, i) => {
      expect(cssFaces[i]).toEqual({ family: face.family, style: face.style, weight: face.weight, url: face.url });
    });
  });

  it('names no bare Inter or Monaspace Argon family in any stylesheet', () => {
    expect(bareFamily("font-family: 'Inter', sans-serif;")).toBe(true);
    expect(bareFamily("--font-family-mono: 'Monaspace Argon'")).toBe(true);
    expect(bareFamily(`font-family: '${FONT_FAMILY.sans}', sans-serif;`)).toBe(false);
    expect(bareFamily(`--font-family-mono: '${FONT_FAMILY.mono}', monospace;`)).toBe(false);
    for (const file of cssFiles(join(ROOT, 'src-web'))) {
      expect(bareFamily(readFileSync(file, 'utf8')), file).toBe(false);
    }
  });

  it.each(FONT_FACES.map((f) => f.url))('%s exists under public/', (url) => {
    expect(existsSync(join(ROOT, 'public' + url))).toBe(true);
  });
});
