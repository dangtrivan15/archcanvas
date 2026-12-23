import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Whether a project can be written has one answer: `session.canEdit()`, which reads the source's write capability.
// The capability is read nowhere else, so a second form of the question can't grow back.
const ROOT = join(__dirname, '..', '..');
const ALLOWED = (f: string) => f.startsWith('src-web/platform/') || f === 'src-web/session/session.ts';
const READ = /capabilities\??\.write\b/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('capabilities.write', () => {
  it('is read only under src-web/platform/ and in src-web/session/session.ts', () => {
    const seen = files(join(ROOT, 'src-web')).map((f) => relative(ROOT, f).split('\\').join('/'));
    const reads = (f: string) => READ.test(readFileSync(join(ROOT, f), 'utf8'));
    // The walk sees real files, and the pattern matches where the capability is read.
    expect(seen).toContain('src-web/session/session.ts');
    expect(reads('src-web/session/session.ts')).toBe(true);
    expect(seen.filter((f) => !ALLOWED(f) && reads(f))).toEqual([]);
  });
});
