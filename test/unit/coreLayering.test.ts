import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CORE = join(process.cwd(), 'src-web/core');
const APP_LAYERS = ['store', 'session', 'shell', 'components'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe('core layering', () => {
  it('no file under core/ imports store, session, shell or components', () => {
    const layers = APP_LAYERS.join('|');
    const spec = new RegExp(
      `(?:from|import)\\s*\\(?\\s*['"](?:@/|(?:\\.\\./)+)(?:${layers})(?:/|['"])`,
    );
    const offenders = files(CORE).filter((f) => spec.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
