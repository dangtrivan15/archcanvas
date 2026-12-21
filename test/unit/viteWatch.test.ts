import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import config, { unwatched } from '../../vite.config';

const ROOT = join(__dirname, '..', '..');
type Matcher = string | RegExp | ((file: string) => boolean);
const { ignored } = (config as { server: { watch: { ignored: Matcher[] } } }).server.watch;

describe('the dev server watch', () => {
  // The watcher matches globs against absolute paths, so `**/archcanvas/**` also matches a
  // checkout that is itself called `archcanvas`, and the dev server stops reloading.
  it('ignores folders by a matcher anchored to the repo, never by a glob', () => {
    expect(ignored.filter((m) => typeof m !== 'function')).toEqual([]);
  });

  it("watches this checkout's app source and leaves out its own project, tests and docs", () => {
    const skip = (file: string) => ignored.some((m) => typeof m === 'function' && m(file));
    expect(skip(ROOT)).toBe(false);
    expect(skip(join(ROOT, 'src-web/App.tsx'))).toBe(false);
    expect(skip(join(ROOT, 'archcanvas'))).toBe(true);
    expect(skip(join(ROOT, 'archcanvas/main.yaml'))).toBe(true);
    expect(skip(join(ROOT, 'test/unit/viteWatch.test.ts'))).toBe(true);
  });

  describe('unwatched', () => {
    it.each(['/work/archcanvas', '/home/u/test/docs/tmp/scripts/repo'])(
      'watches the source of a checkout at %s, whatever the folders above it are called',
      (root) => {
        const skip = unwatched(root);
        expect(skip(root)).toBe(false);
        expect(skip(`${root}/src-web/App.tsx`)).toBe(false);
        expect(skip(`${root}/index.html`)).toBe(false);
      },
    );

    it.each(['archcanvas', 'test', 'docs', 'bak', 'tmp', 'scripts', 'playwright-report', 'test-results'])(
      'leaves out the folder %s at the root and everything in it',
      (name) => {
        const skip = unwatched('/work/archcanvas');
        expect(skip(`/work/archcanvas/${name}`)).toBe(true);
        expect(skip(`/work/archcanvas/${name}/deep/file.ts`)).toBe(true);
      },
    );

    it('matches whole folder names only', () => {
      const skip = unwatched('/work/repo');
      expect(skip('/work/repo/archcanvasx/a.ts')).toBe(false);
      expect(skip('/work/repo/tests/a.ts')).toBe(false);
      expect(skip('/work/repo/src-web/test/a.ts')).toBe(false);
    });
  });
});
