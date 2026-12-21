// Delete with src-cli/commands/migrate.ts.
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const ALLOWED = 'src-cli/commands/migrate.ts';
/** The old dot-prefixed folder name, but not a host name such as registry.archcanvas.dev. */
const OLD_NAME = /(?<![\w.-])\.archcanvas(?![\w.-])/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('the old project folder name', () => {
  it('appears only in the migrate command', () => {
    const seen = ['src-web', 'src-cli']
      .flatMap((d) => files(join(ROOT, d)))
      .map((f) => relative(ROOT, f).split('\\').join('/'));
    // The walk sees real files, and the pattern matches the one file that may hold the name.
    expect(seen).toContain(ALLOWED);
    expect(OLD_NAME.test(readFileSync(join(ROOT, ALLOWED), 'utf8'))).toBe(true);
    expect(seen.filter((f) => f !== ALLOWED && OLD_NAME.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([]);
  });
});
