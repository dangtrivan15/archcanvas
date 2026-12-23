import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Components and non-React modules act on the session they are given. Reaching a session store hook's state
// directly, or the default session, would bind them to the one website session and break once a page holds several.
// Only the three modules that define, provide or pick the website's session may reach it.
const ROOT = join(__dirname, '..', '..');
const EXEMPT: string[] = [];
const EXEMPT_FILES = [
  'src-web/session/bridge.ts', 'src-web/session/context.tsx', 'src-web/shell/currentSession.ts',
];
const STORES = [
  'File', 'Graph', 'Canvas', 'History', 'Navigation', 'Placement', 'NodeSize', 'Tool', 'Clipboard',
  'PinAction', 'ZoneDialog', 'Validation', 'DiskSync', 'Diff', 'Base', 'Registry',
];
const REACH = new RegExp(
  `\\buse(${STORES.join('|')})Store\\s*\\??\\.\\s*(getState|setState|subscribe|getInitialState)\\b|\\bdefaultSession\\(`,
);
// The shell picks the website's session with currentSession(); components and the app root get theirs from useSession().
// Importing shell/currentSession in any form (alias or relative, import or re-export) is the way in, so that is what is banned.
const CURRENT_IMPORT = /\b(?:from|import)\s*\(?\s*['"][^'"]*\bshell\/currentSession(?:\.ts)?['"]/;
const COMPONENT_SIDE = (f: string) => f.startsWith('src-web/components/') || f === 'src-web/App.tsx';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const seen = files(join(ROOT, 'src-web'))
  .map((f) => relative(ROOT, f).split('\\').join('/'))
  .filter((f) => /\.tsx?$/.test(f));
// Whole-file text, so a match split over a newline is caught.
const text = (f: string) => readFileSync(join(ROOT, f), 'utf8');

describe('session reach', () => {
  it('no module outside the session files reaches a session store or the default session', () => {
    const checked = seen.filter((f) => !EXEMPT.some((p) => f.startsWith(p)) && !EXEMPT_FILES.includes(f));
    const reaches = (f: string) => REACH.test(text(f));
    // The walk sees real files, components and the app root included, and the pattern matches where the default session is used.
    expect(checked).toContain('src-web/store/fileStore.ts');
    expect(checked).toContain('src-web/components/layout/ProjectGate.tsx');
    expect(checked).toContain('src-web/App.tsx');
    expect(checked).toContain('src-web/main.tsx');
    expect(seen).toContain('src-web/shell/currentSession.ts');
    expect(reaches('src-web/shell/currentSession.ts')).toBe(true);
    expect(checked.filter(reaches)).toEqual([]);
  });

  it('the pattern catches a split, optional-chained or initial-state reach, and leaves page-wide stores alone', () => {
    expect(REACH.test('useFileStore\n  .getState()')).toBe(true);
    expect(REACH.test('useFileStore.getState?.()')).toBe(true);
    expect(REACH.test('useGraphStore.getInitialState()')).toBe(true);
    expect(REACH.test('useUiStore.getState()')).toBe(false);
  });

  it('every session store hook under store/ is in STORES', () => {
    const found = files(join(ROOT, 'src-web', 'store'))
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/export const use(\w+)Store = sessionStore\(/g)].map((m) => m[1]));
    expect([...found].sort()).toEqual([...STORES].sort());
  });

  it('components and the app root never import shell/currentSession', () => {
    const checked = seen.filter(COMPONENT_SIDE);
    expect(checked).toContain('src-web/components/layout/ProjectGate.tsx');
    expect(checked).toContain('src-web/App.tsx');
    // Positive controls: the pattern matches each import form, and a real file that imports it.
    expect(CURRENT_IMPORT.test("import { currentSession } from '@/shell/currentSession';")).toBe(true);
    expect(CURRENT_IMPORT.test("import { currentSession } from '../../shell/currentSession';")).toBe(true);
    expect(CURRENT_IMPORT.test("export { currentSession } from './shell/currentSession';")).toBe(true);
    expect(CURRENT_IMPORT.test("const m = await import('@/shell/currentSession');")).toBe(true);
    expect(CURRENT_IMPORT.test("import { useOpenStore } from '@/shell/openStore';")).toBe(false);
    expect(CURRENT_IMPORT.test(text('src-web/main.tsx'))).toBe(true);
    expect(checked.filter((f) => CURRENT_IMPORT.test(text(f)))).toEqual([]);
  });
});
