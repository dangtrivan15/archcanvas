import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { installWindowHooks } from '@/shell/windowHooks';
import { currentSession, replaceSession, subscribeCurrentSession } from '@/shell/currentSession';
import { useUiStore } from '@/store/uiStore';
import { useRegistryStatusStore } from '@/shell/registryService';
import { getServiceWorkerSignals } from '@/shell/serviceWorker';

const HOOKS = {
  fileStore: 'file',
  graphStore: 'graph',
  baseStore: 'base',
  diffStore: 'diff',
  validationStore: 'validation',
  registryStore: 'types',
} as const;

beforeAll(() => installWindowHooks());
afterEach(() => currentSession().dispose());

const hook = (name: string) => (window as unknown as Record<string, unknown>)[`__archcanvas_${name}__`];

describe('window hooks', () => {
  it.each(Object.entries(HOOKS))('%s is the current session\'s %s store', (name, key) => {
    expect(hook(name)).toBe(currentSession()[key]);
  });

  it('registryStore reads the types store', () => {
    expect(hook('registryStore')).toBe(currentSession().types);
  });

  it('the website-wide hooks name the store and the signals themselves', () => {
    expect(hook('uiStore')).toBe(useUiStore);
    expect(hook('registryStatus')).toBe(useRegistryStatusStore);
    expect(hook('serviceWorker')).toBe(getServiceWorkerSignals);
    expect(hook('subscribeSession')).toBe(subscribeCurrentSession);
    expect(typeof hook('canvasCommand')).toBe('function');
  });

  it('follow a replaced session', () => {
    const previous = currentSession();
    const next = replaceSession();
    for (const [name, key] of Object.entries(HOOKS) as [string, (typeof HOOKS)[keyof typeof HOOKS]][]) {
      expect(hook(name), name).toBe(next[key]);
      expect(hook(name), name).not.toBe(previous[key]);
    }
  });

  it('each is a getter with no setter, and configurable', () => {
    for (const name of Object.keys(HOOKS)) {
      const d = Object.getOwnPropertyDescriptor(window, `__archcanvas_${name}__`)!;
      expect(typeof d.get, name).toBe('function');
      expect(d.set, name).toBeUndefined();
      expect(d.configurable, name).toBe(true);
    }
  });
});

describe('no module but the window hooks names a session hook', () => {
  const ROOT = join(__dirname, '../../..');
  const NAME = /__archcanvas_(file|graph|base|diff|validation|registry)Store__/;
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((e) => {
      const p = join(dir, e);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  }

  it('the pattern matches a fixture', () => {
    expect(NAME.test('window.__archcanvas_fileStore__ = useFileStore;')).toBe(true);
    expect(NAME.test('window.__archcanvas_uiStore__ = useUiStore;')).toBe(false);
  });

  it('src-web names them only in shell/windowHooks.ts', () => {
    const files = walk(join(ROOT, 'src-web')).filter((f) => /\.tsx?$/.test(f));
    const rel = files.map((f) => relative(ROOT, f).split('\\').join('/'));
    expect(rel).toContain('src-web/shell/windowHooks.ts');
    const naming = rel.filter((_, i) => NAME.test(readFileSync(files[i], 'utf8')));
    // The getters build the names from a template, so the file does not hold them literally either.
    expect(naming).toEqual([]);
  });
});
