import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// A spec that takes `test` from plain Playwright reaches the live community registry.
const DIRS = ['test/e2e', 'test/visual'];

describe('Playwright specs', () => {
  it('take `test` from the offline-registry fixture, never from @playwright/test', () => {
    const offenders: string[] = [];
    for (const dir of DIRS) {
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.spec.ts'))) {
        const source = readFileSync(join(dir, file), 'utf-8');
        const plain = /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*['"]@playwright\/test['"]/.test(source);
        if (plain) offenders.push(join(dir, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
