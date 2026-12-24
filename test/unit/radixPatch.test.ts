import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

/** The workbench's focus trap works through a shadow root only with a patched Radix FocusScope. These pin the patch's parts. */
describe('the Radix FocusScope patch', () => {
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version: string }> };
  const entries = (name: string) => Object.entries(lock.packages).filter(([k]) => k.endsWith(`node_modules/${name}`));

  it('control: the lockfile search finds a package it should', () => {
    expect(entries('@radix-ui/react-dialog').length).toBeGreaterThan(0);
  });

  it('the lockfile holds exactly one react-focus-scope, at the patched version', () => {
    const found = entries('@radix-ui/react-focus-scope');
    expect(found.map(([, v]) => v.version)).toEqual(['1.1.7']);
  });

  it('the patch file for that version exists', () => {
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-focus-scope+1.1.7.patch'))).toBe(true);
  });

  it('the installed module carries the patch', () => {
    expect(read('node_modules/@radix-ui/react-focus-scope/dist/index.mjs')).toContain('ArchCanvas patch: focus through open shadow roots');
  });

  it('postinstall applies patches', () => {
    expect((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts.postinstall).toBe('patch-package');
  });

  it('the Dockerfile copies patches before it installs', () => {
    const docker = read('Dockerfile');
    const copy = docker.indexOf('COPY patches');
    const install = docker.indexOf('RUN npm ci');
    expect(copy).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(-1);
    expect(copy).toBeLessThan(install);
  });
});
