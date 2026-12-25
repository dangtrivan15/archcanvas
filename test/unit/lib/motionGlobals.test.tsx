import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { motion } from 'motion/react';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

afterEach(cleanup);

/**
 * Motion set `window.MotionIsMounted` when its first component mounted. On a host page that flag is the host's: it
 * stops the host's own Motion from starting its optimised appear animations. A patch removes the write; only that
 * appear path, which the workbench never uses, read it.
 */
describe('the Motion patch', () => {
  it('mounting a motion component adds no name to the page\'s window', () => {
    const keys = Object.getOwnPropertyNames(window);
    render(<motion.div animate={{ opacity: 1 }} initial={{ opacity: 0 }} />);
    expect('MotionIsMounted' in window).toBe(false);
    expect(Object.getOwnPropertyNames(window).filter((key) => !keys.includes(key) && key.startsWith('Motion'))).toEqual([]);
  });

  it('the lockfile holds exactly one framer-motion, at the patched version, and the patch file exists', () => {
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version: string }> };
    const copies = Object.entries(lock.packages).filter(([k]) => k.endsWith('node_modules/framer-motion'));
    expect(copies.map(([, v]) => v.version)).toEqual(['12.38.0']);
    expect(existsSync(resolve(root, 'patches/framer-motion+12.38.0.patch'))).toBe(true);
  });

  it.each([
    'dist/es/motion/utils/use-visual-element.mjs',
    'dist/cjs/feature-bundle-BieBX2Jn.js',
    'dist/cjs/m.js',
    'dist/framer-motion.dev.js',
  ])('the installed %s carries the patch', (file) => {
    const dist = read(`node_modules/framer-motion/${file}`);
    expect(dist).toContain('ArchCanvas patch');
    expect(dist).not.toContain('window.MotionIsMounted = true');
  });
});
