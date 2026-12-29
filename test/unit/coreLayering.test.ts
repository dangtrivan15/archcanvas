import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CORE = join(process.cwd(), 'src-web/core');
const STORE = join(process.cwd(), 'src-web/store');
const APP_LAYERS = ['store', 'session', 'shell', 'components'];

/** An import of `layers` from `@/` or by a relative path. */
const importOf = (layers: string[]) =>
  new RegExp(`(?:from|import)\\s*\\(?\\s*['"](?:@/|(?:\\.\\./)+)(?:${layers.join('|')})(?:/|['"])`);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe('core layering', () => {
  it('no file under core/ imports store, session, shell or components', () => {
    const spec = importOf(APP_LAYERS);
    const offenders = files(CORE).filter((f) => spec.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

describe('store layering', () => {
  it('no file under store/ imports components', () => {
    const spec = importOf(['components']);
    const offenders = files(STORE).filter((f) => spec.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
