import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Whether a project can be written has one answer, the session's current source (`session.canEdit()`, and the
// session's write gate). A file system's own read-only flag is the platform's business only.
const ROOT = join(__dirname, '..', '..');
const PLATFORM = 'src-web/platform/';
const CALL = /\bisWritable\(/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('isWritable', () => {
  it('is called only under src-web/platform/', () => {
    const seen = files(join(ROOT, 'src-web')).map((f) => relative(ROOT, f).split('\\').join('/'));
    const calls = (f: string) => CALL.test(readFileSync(join(ROOT, f), 'utf8'));
    // The walk sees real files, and the pattern matches where the function is defined.
    expect(seen).toContain(`${PLATFORM}fileSystem.ts`);
    expect(calls(`${PLATFORM}fileSystem.ts`)).toBe(true);
    expect(seen.filter((f) => !f.startsWith(PLATFORM) && calls(f))).toEqual([]);
  });
});
