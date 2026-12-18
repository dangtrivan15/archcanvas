// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NODE_FONTS } from '@/lib/nodeFonts';

// Opening a project waits for NODE_FONTS by name. A name no @font-face declares matches no face,
// so `document.fonts.load` resolves at once and the open would stop waiting for the font that
// sizes the nodes, without any error.

const CSS = readFileSync(fileURLToPath(new URL('../../../src-web/index.css', import.meta.url)), 'utf8');

/** Each @font-face rule's family and weight range. */
const faces = [...CSS.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => {
  const family = /font-family:\s*['"]?([^'";]+?)['"]?\s*;/.exec(body)?.[1];
  const weights = (/font-weight:\s*([\d\s]+);/.exec(body)?.[1] ?? '400').trim().split(/\s+/).map(Number);
  return { family, min: weights[0], max: weights.at(-1)! };
});

describe('NODE_FONTS', () => {
  it('reads the declared faces', () => {
    expect(faces.length).toBeGreaterThan(0);
  });

  it.each(NODE_FONTS)('%s names a face index.css declares, in its weight', (spec) => {
    const m = /^(\d+)\s+\S+\s+(.+)$/.exec(spec);
    expect(m, `"${spec}" is "<weight> <size> <family>"`).not.toBeNull();
    const weight = Number(m![1]);
    const family = m![2].replace(/^["']|["']$/g, '');
    const declared = faces.filter((f) => f.family === family);
    expect(declared.map((f) => f.family), `an @font-face for ${family}`).not.toHaveLength(0);
    expect(declared.some((f) => f.min <= weight && weight <= f.max), `${family} at weight ${weight}`).toBe(true);
  });
});
