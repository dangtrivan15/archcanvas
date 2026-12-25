import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

/**
 * ELK's bundled build is compiled Java: on load it set `goog` on the page's window, and its first stack trace set the
 * page's `Error.stackTraceLimit` to 64. A box on a host page writes neither: a patch gives ELK a stand-in window holding
 * only what it reads, and leaves the limit alone.
 */
describe('the ELK patch', () => {
  it('loading ELK and laying out a graph leave the page\'s window and Error as they were', async () => {
    const limit = Error.stackTraceLimit;
    const keys = Object.getOwnPropertyNames(window);
    const { computeLayout } = await import('@/core/layout/elk');
    const result = await computeLayout({
      nodes: [{ id: 'a', type: 'service' }, { id: 'b', type: 'service' }],
      edges: [{ from: { node: 'a' }, to: { node: 'b' } }],
    });
    expect(result.positions.size).toBe(2);
    expect('goog' in window).toBe(false);
    expect('goog' in globalThis).toBe(false);
    expect(Object.getOwnPropertyNames(window).filter((key) => !keys.includes(key))).toEqual([]);
    expect(Error.stackTraceLimit).toBe(limit);
  });

  it('the lockfile holds exactly one elkjs, at the patched version, and the patch file exists', () => {
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version: string }> };
    const copies = Object.entries(lock.packages).filter(([k]) => k.endsWith('node_modules/elkjs'));
    expect(copies.map(([, v]) => v.version)).toEqual(['0.11.1']);
    expect(existsSync(resolve(root, 'patches/elkjs+0.11.1.patch'))).toBe(true);
  });

  it('the installed bundle carries the patch', () => {
    const bundle = read('node_modules/elkjs/lib/elk.bundled.js');
    expect(bundle).toContain('ArchCanvas patch: a stand-in for the window');
    expect(bundle).not.toContain('Error.stackTraceLimit=');
  });
});
