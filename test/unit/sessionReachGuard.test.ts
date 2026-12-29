import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SHELL_ENTRY, SHELL_TESTS } from '../helpers/sessionExemptions';

// Components and non-React modules act on the session they are given. A session store hook has no static API, so
// `useFileStore.getState()` and its kin don't compile; this guard keeps them from coming back, written directly or
// through a cast on the hook, `(useFileStore as any).getState()`, which compiles. Sessions are made only by the
// session modules and the shell.
const ROOT = join(__dirname, '..', '..');
const STORES = [
  'File', 'Graph', 'Canvas', 'History', 'Navigation', 'Placement', 'NodeSize', 'Tool', 'Clipboard',
  'PinAction', 'ZoneDialog', 'JobDialog', 'Validation', 'DiskSync', 'Diff', 'Base', 'Registry',
];
const HOOK = `use(?:${STORES.join('|')})Store`;
const STATIC = `\\s*\\??\\.\\s*(?:getState|setState|subscribe|getInitialState)\\b`;
// A static straight after the hook's name, or after a cast on it: `as`, then anything up to a `)` that a static
// follows, within one statement.
const REACH = new RegExp(`\\b${HOOK}${STATIC}|\\b${HOOK}\\s+as\\b[^;]*?\\)${STATIC}`);
// The shell picks the website's session with currentSession(); components and the app root get theirs from useSession().
// Importing shell/currentSession in any form (alias or relative, import or re-export) is the way in, so that is what is banned.
const CURRENT_IMPORT = /\b(?:from|import)\s*\(?\s*['"][^'"]*\bshell\/currentSession(?:\.ts)?['"]/;
// Only the shell and the entry module that starts it may import it; every other src-web module is given its session.
const MAY_IMPORT_CURRENT = (f: string) => f.startsWith('src-web/shell/') || f === 'src-web/main.tsx';
// A test that imports the shell's provider renders under the website's session, as one that imports currentSession does.
const PROVIDER_IMPORT = /\b(?:from|import)\s*\(?\s*['"][^'"]*\bshell\/CurrentSessionProvider(?:\.tsx)?['"]/;
// The session modules define createSession(), the shell makes the website's sessions with it, and the component shell
// makes each box's; nothing else does. Only the component itself, not the rest of `embed/`: the controller is handed one.
const CREATES = /\bcreateSession\(/;
const MAY_CREATE = (f: string) =>
  f.startsWith('src-web/session/') || f.startsWith('src-web/shell/') || f === 'src-web/embed/ArchCanvas.tsx';
// This file: its pattern controls are string literals that match, so the walks over the tests skip it, and only it.
const GUARD = 'test/unit/sessionReachGuard.test.ts';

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
  it('no module reaches a session store hook\'s state', () => {
    const reaches = (f: string) => REACH.test(text(f));
    // The walk sees real files, components and the app root included, and the pattern matches a reach.
    expect(seen).toContain('src-web/store/fileStore.ts');
    expect(seen).toContain('src-web/components/layout/ProjectGate.tsx');
    expect(seen).toContain('src-web/App.tsx');
    expect(seen).toContain('src-web/main.tsx');
    expect(REACH.test('const { fs } = useFileStore.getState();')).toBe(true);
    expect(seen.filter(reaches)).toEqual([]);
  });

  it('the pattern catches a split, optional-chained or initial-state reach, and leaves page-wide stores alone', () => {
    expect(REACH.test('useFileStore\n  .getState()')).toBe(true);
    expect(REACH.test('useFileStore.getState?.()')).toBe(true);
    expect(REACH.test('useGraphStore.getInitialState()')).toBe(true);
    expect(REACH.test('useUiStore.getState()')).toBe(false);
  });

  it('the pattern catches each static reached through a cast on the hook, and leaves a cast page-wide store alone', () => {
    expect(REACH.test('(useFileStore as any).getState()')).toBe(true);
    expect(REACH.test('(useFileStore as unknown as StoreApi<FileStoreState>).setState({ fs: null })')).toBe(true);
    expect(REACH.test('(useGraphStore as never).subscribe(listener)')).toBe(true);
    expect(REACH.test('(useGraphStore as any).getInitialState()')).toBe(true);
    expect(REACH.test('(useCanvasStore\n  as unknown as { getState: () => CanvasState })\n  ?.getState()')).toBe(true);
    expect(REACH.test('(useUiStore as any).getState()')).toBe(false);
    expect(REACH.test('const hook = useFileStore as unknown as Hook; hook().getState();')).toBe(false);
  });

  it('every session store hook under store/ is in STORES', () => {
    const found = files(join(ROOT, 'src-web', 'store'))
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/export const use(\w+)Store = sessionStore\(/g)].map((m) => m[1]));
    expect([...found].sort()).toEqual([...STORES].sort());
  });

  it('only the session modules and the shell make sessions', () => {
    const misplaced = (f: string, source: string) => !MAY_CREATE(f) && CREATES.test(source);
    // Controls: the shell's own call matches the pattern, and the same call in a component breaks the rule.
    expect(CREATES.test(text('src-web/shell/currentSession.ts'))).toBe(true);
    expect(misplaced('src-web/shell/currentSession.ts', text('src-web/shell/currentSession.ts'))).toBe(false);
    expect(misplaced('src-web/components/layout/ProjectGate.tsx', 'const session = createSession();')).toBe(true);
    // The component shell makes its box's session; the rest of embed/ is handed one.
    expect(CREATES.test(text('src-web/embed/ArchCanvas.tsx'))).toBe(true);
    expect(misplaced('src-web/embed/ArchCanvas.tsx', text('src-web/embed/ArchCanvas.tsx'))).toBe(false);
    expect(misplaced('src-web/embed/controller.ts', 'createSession()')).toBe(true);
    expect(seen.filter((f) => misplaced(f, text(f)))).toEqual([]);
  });

  it('only the shell and main.tsx import shell/currentSession', () => {
    const misplaced = (f: string, source: string) => !MAY_IMPORT_CURRENT(f) && CURRENT_IMPORT.test(source);
    const checked = seen.filter((f) => !MAY_IMPORT_CURRENT(f));
    expect(checked).toContain('src-web/components/layout/ProjectGate.tsx');
    expect(checked).toContain('src-web/App.tsx');
    expect(checked).toContain('src-web/store/graphStore.ts');
    // Positive controls: the pattern matches each import form, and a real file that imports it.
    expect(CURRENT_IMPORT.test("import { currentSession } from '@/shell/currentSession';")).toBe(true);
    expect(CURRENT_IMPORT.test("import { currentSession } from '../../shell/currentSession';")).toBe(true);
    expect(CURRENT_IMPORT.test("export { currentSession } from './shell/currentSession';")).toBe(true);
    expect(CURRENT_IMPORT.test("const m = await import('@/shell/currentSession');")).toBe(true);
    expect(CURRENT_IMPORT.test("import { useOpenStore } from '@/shell/openStore';")).toBe(false);
    expect(CURRENT_IMPORT.test(text('src-web/main.tsx'))).toBe(true);
    // A store, lib, export or session module that imports it breaks the rule; main.tsx and the shell do not.
    const fixture = "import { currentSession } from '@/shell/currentSession';\ncurrentSession().file.getState();";
    expect(misplaced('src-web/store/graphStore.ts', fixture)).toBe(true);
    expect(misplaced('src-web/lib/fixture.ts', fixture)).toBe(true);
    expect(misplaced('src-web/session/fixture.ts', "import { currentSession } from '../shell/currentSession';")).toBe(true);
    expect(misplaced('src-web/components/layout/ProjectGate.tsx', fixture)).toBe(true);
    expect(misplaced('src-web/main.tsx', fixture)).toBe(false);
    expect(misplaced('src-web/shell/openStore.ts', fixture)).toBe(false);
    expect(seen.filter((f) => misplaced(f, text(f)))).toEqual([]);
  });

  // Tests act on a session they made or were given. SHELL_TESTS lists the ones that reach the website's session
  // the way the shell does, through currentSession() or renderInShell.
  const testFiles = files(join(ROOT, 'test'))
    .map((f) => relative(ROOT, f).split('\\').join('/'))
    .filter((f) => /\.tsx?$/.test(f));
  const reachesTest = (f: string) => REACH.test(text(f));

  it('no test reaches a session store hook\'s state', () => {
    const checked = testFiles.filter((f) => f !== GUARD);
    // Positive controls: the walk sees a store test, a component test, a mocked test and a shell test,
    // and the one file it skips is this one, whose literals match.
    expect(checked).toContain('test/unit/store/graphStore.test.ts');
    expect(checked).toContain('test/components/canvas/UnavailableCanvas.test.tsx');
    expect(checked).toContain('test/unit/components/shared/CommandPalette.test.tsx');
    expect(checked).toContain('test/store/fileStore-open.test.ts');
    expect(testFiles).toContain(GUARD);
    expect(reachesTest(GUARD)).toBe(true);
    expect(checked.filter(reachesTest)).toEqual([]);
  });

  it('only tests of the shell import shell/currentSession or its provider, and each shell test still drives the shell', () => {
    // helpers/session.tsx imports the provider to define renderInShell, so it is the one file skipped.
    const imports = (source: string) => CURRENT_IMPORT.test(source) || PROVIDER_IMPORT.test(source);
    const importing = testFiles.filter((f) => imports(text(f)));
    expect(importing.filter((f) => f !== GUARD && f !== 'test/helpers/session.tsx' && !SHELL_TESTS.includes(f))).toEqual([]);
    // Positive controls: a fixture that imports only the provider is caught, in either specifier style.
    expect(PROVIDER_IMPORT.test("import { CurrentSessionProvider } from '@/shell/CurrentSessionProvider';")).toBe(true);
    expect(PROVIDER_IMPORT.test("import { CurrentSessionProvider } from '../../src-web/shell/CurrentSessionProvider';")).toBe(true);
    expect(PROVIDER_IMPORT.test("import { useOpenStore } from '@/shell/openStore';")).toBe(false);
    expect(importing).toContain('test/helpers/session.tsx');
    // Positive control: the pattern finds a real import, and this file's literals.
    expect(importing).toContain('test/unit/shell/openStore.test.tsx');
    expect(importing).toContain(GUARD);
    // Self-pruning: every shell test calls a real shell entry point; importing currentSession alone does not count.
    for (const f of SHELL_TESTS) {
      expect(testFiles, f).toContain(f);
      expect(SHELL_ENTRY.test(text(f)), f).toBe(true);
    }
  });

  it('no test outside SHELL_TESTS calls a shell entry point', () => {
    // Positive control: a fixture with one entry point matches, and a currentSession call alone does not.
    expect(SHELL_ENTRY.test('startRegistryService(session);')).toBe(true);
    expect(SHELL_ENTRY.test('currentSession().types.getState()')).toBe(false);
    // sessionExemptions.ts holds the pattern as a literal, helpers/session.tsx defines renderInShell, and this
    // file holds the fixture above.
    const DEFINERS = ['test/helpers/sessionExemptions.ts', 'test/helpers/session.tsx', GUARD];
    const holders = testFiles.filter((f) => !DEFINERS.includes(f) && SHELL_ENTRY.test(text(f)));
    expect(holders.filter((f) => !SHELL_TESTS.includes(f))).toEqual([]);
  });

  it('the test pattern catches a mocked static and passes a mock definition and the converted forms', () => {
    expect(REACH.test('vi.mocked(useGraphStore.getState)')).toBe(true);
    expect(REACH.test('useGraphStore: { getState }')).toBe(false);
    expect(REACH.test('session.graph.getState()')).toBe(false);
    expect(REACH.test('currentSession().file.getState()')).toBe(false);
  });
});
