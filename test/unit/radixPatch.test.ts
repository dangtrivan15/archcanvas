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

  it('the lockfile holds exactly one react-focus-guards, at the patched version, and every dependent admits it', () => {
    expect(entries('@radix-ui/react-focus-guards').map(([, v]) => v.version)).toEqual(['1.1.3']);
    const asked = Object.values(lock.packages).flatMap((p) => {
      const range = (p as { dependencies?: Record<string, string> }).dependencies?.['@radix-ui/react-focus-guards'];
      return range === undefined ? [] : [range];
    });
    expect(asked.length).toBeGreaterThan(0);
    for (const range of asked) {
      const m = /^\^?1\.1\.(\d+)$/.exec(range);
      expect(m && Number(m[1]) <= 3, range).toBeTruthy();
    }
  });

  it.each([
    ['@radix-ui/react-dialog', '1.1.15'],
    ['@radix-ui/react-menu', '2.1.16'],
    ['@radix-ui/react-popover', '1.1.15'],
    ['@radix-ui/react-roving-focus', '1.1.11'],
    ['@radix-ui/react-dismissable-layer', '1.1.11'],
    ['@radix-ui/react-scroll-area', '1.2.10'],
  ])('the lockfile pins %s at the patched version %s, for every dependent', (name, version) => {
    expect(entries(name).map(([, v]) => v.version)).toEqual([version]);
    const asked = Object.values(lock.packages).flatMap((p) => {
      const range = (p as { dependencies?: Record<string, string> }).dependencies?.[name];
      return range === undefined ? [] : [range];
    });
    expect(asked.length).toBeGreaterThan(0);
    // Each dependent's range admits the patched version, so npm never installs a second, unpatched copy beside it.
    const [major, minor, patch] = version.split('.');
    for (const range of asked) {
      const m = new RegExp(`^\\^?${major}\\.${minor}\\.(\\d+)$`).exec(range);
      expect(m && Number(m[1]) <= Number(patch), range).toBeTruthy();
    }
  });

  it('the patch files for those versions exist', () => {
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-focus-scope+1.1.7.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-dialog+1.1.15.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-focus-guards+1.1.3.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-menu+2.1.16.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-popover+1.1.15.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-roving-focus+1.1.11.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-dismissable-layer+1.1.11.patch'))).toBe(true);
    expect(existsSync(resolve(root, 'patches/@radix-ui+react-scroll-area+1.2.10.patch'))).toBe(true);
  });

  it('the installed module carries the patch', () => {
    expect(read('node_modules/@radix-ui/react-focus-scope/dist/index.mjs')).toContain('ArchCanvas patch: focus through open shadow roots');
  });

  it('the installed dialog carries its patch', () => {
    expect(read('node_modules/@radix-ui/react-dialog/dist/index.mjs')).toContain('ArchCanvas patch: look the title and description up');
  });

  it('the installed focus guards no longer always go in the page body', () => {
    for (const file of ['index.mjs', 'index.js']) {
      const dist = read(`node_modules/@radix-ui/react-focus-guards/dist/${file}`);
      expect(dist, file).not.toContain('document.body.insertAdjacentElement');
      expect(dist, file).toContain('ArchCanvas patch: the guards go at the edges');
    }
  });

  it.each(['react-dialog', 'react-menu', 'react-popover'])('the installed %s hands its content to the focus guards', (name) => {
    const dist = read(`node_modules/@radix-ui/${name}/dist/index.mjs`);
    expect(dist).toContain('ArchCanvas patch: the guards go in the content\'s own tree');
    expect(dist).toContain('useFocusGuards(contentRef);');
    expect(dist).not.toContain('useFocusGuards();');
  });

  // Moving focus between items and typeahead ask where focus is; through a shadow root, the page's answer is the host.
  it.each(['react-menu', 'react-roving-focus'])('the installed %s reads focus through open shadow roots', (name) => {
    const dist = read(`node_modules/@radix-ui/${name}/dist/index.mjs`);
    expect(dist).toContain('ArchCanvas patch: focus through open shadow roots');
    // The one read left is the helper's own first step.
    expect(dist.match(/document\.activeElement/g)).toHaveLength(1);
  });

  // A box's layer hears Escape at the box's shadow root, where the box types it again. Its outside listeners stay on
  // the document.
  it('the installed dismissable layer hears Escape at its own shadow root', () => {
    for (const file of ['index.mjs', 'index.js']) {
      const dist = read(`node_modules/@radix-ui/react-dismissable-layer/dist/${file}`);
      expect(dist, file).toContain('escapeRoot(');
      expect(dist, file).toContain('}, escapeRoot(node, ownerDocument));');
      expect(dist.match(/\}, ownerDocument\);/g), file).toHaveLength(2);
    }
  });

  // A viewport that rendered its own <style> would be blocked under a strict CSP; its two rules live in index.css.
  it('the installed scroll area renders no inline style, and the app stylesheet carries its rules', () => {
    for (const file of ['index.mjs', 'index.js']) {
      const dist = read(`node_modules/@radix-ui/react-scroll-area/dist/${file}`);
      expect(dist, file).toContain('ArchCanvas patch: no inline <style>');
      expect(dist, file).not.toContain('dangerouslySetInnerHTML');
    }
    const css = read('src-web/index.css');
    expect(css).toContain('[data-radix-scroll-area-viewport]');
    expect(css).toContain('[data-radix-scroll-area-viewport]::-webkit-scrollbar');
  });

  it('postinstall applies patches', () => {
    expect((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts.postinstall).toBe('patch-package --error-on-fail');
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
