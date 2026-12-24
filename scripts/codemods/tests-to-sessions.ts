// Moves tests off the session store hooks' statics and the default session (M2 Phase 5). Phase 6 deletes it,
// together with the statics it rewrites.
//
//   bun scripts/codemods/tests-to-sessions.ts [--list] [--renders-only] <files…>
//
// Each file gets one mode:
//   skip   on TEST_EXEMPT: left as it is.
//   shell  drives shell code that acts on the website's session (the open store's opens, the registry service):
//          `useXStore.getState()` becomes `currentSession().x.getState()`, called at each use.
//   test   everything else: the file gets `let session` and a top-level beforeEach that makes a test session;
//          statics become `session.x.getState()`, the default session becomes `session`, renders are wrapped in it.
// What can't be rewritten safely is left and flagged, printed as `file:line: reason`. --list prints each file's
// mode and flags and writes nothing; otherwise each changed file is rewritten in place. --renders-only wraps
// renders, and adds the session they need, without rewriting statics: the pass for files that only render.
//
// It parses with the TypeScript compiler API and splices text at node positions, so nothing outside an edit is
// reprinted, and a second run changes nothing.
import ts from 'typescript';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_EXEMPT } from '../../test/helpers/sessionExemptions';

/** The repository root. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export type Mode = 'test' | 'shell' | 'skip';
/** A session store hook: its key on a session, and the module that exports it. */
export interface Hook {
  key: string;
  module: string;
}
export interface Context {
  hooks: ReadonlyMap<string, Hook>;
  /** Repository-relative paths that are left as they are. */
  exempt: ReadonlySet<string>;
  /** Wrap renders, and add the session they need, without rewriting statics. */
  rendersOnly?: boolean;
}
export interface Flag {
  line: number;
  reason: string;
}
export interface Result {
  mode: Mode;
  output: string;
  /** Statics and default-session uses rewritten. */
  rewrites: number;
  /** Renders given the session. */
  renders: number;
  flags: Flag[];
}

const STATICS = new Set(['getState', 'setState', 'subscribe', 'getInitialState']);
const SESSION_MODULES = new Set(['@/session', '@/session/bridge']);
const SHELL_MODULES = new Set(['@/shell/openStore', '@/shell/registryService', '@/shell/currentSession']);
/** Calls into shell code that acts on the website's session, or renders of the parts that make them. */
const DRIVES_SHELL =
  /useOpenStore\.getState\(\)\.(open|openPickedFolder|openRecent|pickCopy|resolveReplace|openCopy|completeOnboarding|cancelOnboarding)\(|startRegistryService\(|currentSession\(|<ProjectGate\b|<App\b/;
const HELPER = 'test/helpers/session';
const HELPER_SPEC = /(^|\/)helpers\/session$/;
const HELPER_NAMES = ['createTestSession', 'renderInSession', 'wrapperFor'];
const WRAPPER = 'wrapperFor(session)';
const BLOCK = 'let session: Session;\nbeforeEach(() => {\n  session = createTestSession();\n});\n';

type Edit = { start: number; end: number; text: string };

/** The session store hooks, read from each `export const useXStore = sessionStore('key')` under src-web/store. */
export function readHookMap(root = ROOT): Map<string, Hook> {
  const dir = join(root, 'src-web', 'store');
  const hooks = new Map<string, Hook>();
  for (const file of filesUnder(dir)) {
    if (!/\.tsx?$/.test(file)) continue;
    const module = `@/store/${relative(dir, file).split(sep).join('/').replace(/\.tsx?$/, '')}`;
    for (const m of readFileSync(file, 'utf8').matchAll(/export const (use\w+Store) = sessionStore\('(\w+)'\)/g)) {
      hooks.set(m[1], { key: m[2], module });
    }
  }
  return hooks;
}

/** The hook map from the source and the exempt list, as the command line uses them. */
export function loadContext(opts: { root?: string; rendersOnly?: boolean } = {}): Context {
  return { hooks: readHookMap(opts.root), exempt: new Set(TEST_EXEMPT), rendersOnly: opts.rendersOnly };
}

/** Converts one test file. `path` is repository-relative: it picks skip mode and the helper's import path. */
export function transform(source: string, path: string, ctx: Context): Result {
  const flags: Flag[] = [];
  const result = (mode: Mode, output = source, rewrites = 0, renders = 0): Result => ({
    mode,
    output,
    rewrites,
    renders,
    flags: flags.sort((a, b) => a.line - b.line),
  });
  if (ctx.exempt.has(path)) return result('skip');

  const sf = parse(path, source);
  const flag = (n: ts.Node, reason: string) => {
    flags.push({ line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, reason });
  };
  const snippet = (n: ts.Node) => n.getText().split('\n')[0].slice(0, 100);

  // 1. What the file imports, destructures from a top-level `await import`, and mocks.
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const hookLocals = new Map<string, Hook>();
  const defaultLocals = new Set<string>();
  const renderLocals = new Map<string, 'render' | 'renderHook'>();
  const bind = (local: string, imported: string, spec: string) => {
    if (ctx.hooks.get(imported)?.module === spec) hookLocals.set(local, ctx.hooks.get(imported)!);
    if (imported === 'defaultSession' && SESSION_MODULES.has(spec)) defaultLocals.add(local);
  };
  for (const d of imports) {
    const named = d.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || d.importClause!.isTypeOnly) continue;
    for (const el of named.elements) {
      if (el.isTypeOnly) continue;
      const imported = (el.propertyName ?? el.name).text;
      bind(el.name.text, imported, specOf(d));
      if (specOf(d) === '@testing-library/react' && (imported === 'render' || imported === 'renderHook')) {
        renderLocals.set(el.name.text, imported);
      }
    }
  }
  const mocked = new Set<string>();
  const dynamicDecls: Array<{ stmt: ts.VariableStatement; pattern: ts.ObjectBindingPattern }> = [];
  /** The last statement of the header: an import, a top-level `await import`, a vi.mock or a vi.hoisted. */
  let header: ts.Statement | undefined;
  for (const st of sf.statements) {
    let inHeader = ts.isImportDeclaration(st);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (isViCall(d.initializer, 'hoisted')) inHeader = true;
        const spec = dynamicImportSpec(d.initializer);
        if (spec === undefined) continue;
        inHeader = true;
        if (!ts.isObjectBindingPattern(d.name)) continue;
        dynamicDecls.push({ stmt: st, pattern: d.name });
        for (const el of d.name.elements) {
          if (!ts.isIdentifier(el.name)) continue;
          bind(el.name.text, el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text, spec);
        }
      }
    }
    if (ts.isExpressionStatement(st) && isViCall(st.expression, 'mock')) {
      inHeader = true;
      const spec = moduleSpec(st.expression.arguments[0]);
      if (spec) mocked.add(spec);
    }
    if (ts.isExpressionStatement(st) && isViCall(st.expression, 'hoisted')) inHeader = true;
    if (inHeader) header = st;
  }

  // 2. The mode. A shell module that is mocked doesn't reach the website's session.
  const unmockedShell = imports.some((d) => SHELL_MODULES.has(specOf(d)) && !mocked.has(specOf(d)));
  const mode: Mode = unmockedShell && DRIVES_SHELL.test(source) ? 'shell' : 'test';

  // 3. The file session, if an earlier run added it, and the other bindings named `session`.
  const blockLet = sf.statements.find(isSessionLet);
  const hasBlock = !!blockLet && sf.statements.some(isSessionHook);
  const isDefaultCall = (n: ts.Node): n is ts.CallExpression =>
    ts.isCallExpression(n) && ts.isIdentifier(n.expression) && defaultLocals.has(n.expression.text) && n.arguments.length === 0;
  /** `const session = defaultSession();` in a test: deleted, so the file session takes its place. */
  const absorbed = new Set<ts.Node>();
  const scopes: ts.Node[] = [];
  let moduleSession: ts.Node | undefined;
  if (mode === 'test') {
    walk(sf, (n) => {
      if (declaredName(n) !== 'session') return;
      if (hasBlock && n.parent?.parent === blockLet) return;
      const list = n.parent;
      if (
        ts.isVariableDeclaration(n) && n.initializer && isDefaultCall(n.initializer) && ts.isVariableDeclarationList(list) &&
        list.flags & ts.NodeFlags.Const && list.declarations.length === 1 && ts.isVariableStatement(list.parent) &&
        timing(n) === 'test'
      ) {
        absorbed.add(list.parent);
        return;
      }
      const scope = ts.isParameter(n) ? n.parent : enclosingScope(n);
      if (ts.isSourceFile(scope)) moduleSession = n;
      else scopes.push(scope);
    });
  }
  const shadowed = (n: ts.Node) => scopes.some((s) => contains(s, n));
  /** Why `n` can't use the file session: it runs before any test has made it. */
  const tooEarly = (n: ts.Node): string | undefined => {
    if (mode !== 'test') return undefined;
    const t = timing(n);
    if (t === 'module' || t === 'collection') return 'runs at import or collection time, before any test session exists';
    if (t === 'suite') return 'runs in beforeAll or afterAll, outside any test session';
    return undefined;
  };

  // 4. Identity checks between the default session and a static or the shell's session: rewritten, either
  //    would compare a thing with itself.
  const isStatic = (n: ts.Node): n is ts.Identifier =>
    ts.isIdentifier(n) && hookLocals.has(n.text) && ts.isPropertyAccessExpression(n.parent) &&
    n.parent.expression === n && STATICS.has(n.parent.name.text);
  const isCurrentCall = (n: ts.Node) =>
    ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'currentSession';
  const identity: ts.Node[] = [];
  walk(sf, (n) => {
    if (!isExpectRoot(n)) return;
    const chain = outermostChain(n);
    let other = false;
    let dflt = false;
    walk(chain, (m) => {
      if (isStatic(m) || isCurrentCall(m)) other = true;
      if (isDefaultCall(m)) dflt = true;
    });
    if (other && dflt) {
      identity.push(chain);
      flag(chain, `an identity check of the default session against a store hook or the shell's session: rewritten, it would compare a thing with itself: ${snippet(chain)}`);
    }
    return 'skip';
  });

  // 5. A session store module imported inside a test: after vi.resetModules() it is a fresh instance, and a
  //    hook bound there is out of this script's reach. Other exports of the same instance are harmless.
  const storeModules = new Set([...ctx.hooks.values()].map((h) => h.module));
  const resets: ts.Node[] = [];
  walk(sf, (n) => {
    if (isViCall(n, 'resetModules')) resets.push(n);
  });
  let reimports = 0;
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || n.expression.kind !== ts.SyntaxKind.ImportKeyword) return;
    const spec = moduleSpec(n.arguments[0]);
    if (!spec || !(storeModules.has(spec) || SESSION_MODULES.has(spec)) || mocked.has(spec)) return;
    if (inViFactory(n) || isTopLevelAwaitImport(n)) return;
    const names = destructuredImports(n);
    const reachable = !names || names.some((name) => ctx.hooks.has(name) || name === 'defaultSession');
    if (resets.length > 0) flag(n, `a session store module imported inside the file, a fresh instance after vi.resetModules(): ${snippet(n)}`);
    else if (reachable) flag(n, `a session store hook imported inside a test, out of this script's reach: ${snippet(n)}`);
    else return;
    reimports++;
  });
  if (reimports > 0) {
    for (const n of resets) flag(n, 'vi.resetModules(): the stores this file imports again are fresh module instances');
  }

  // 6. Rewrite each static and each default-session call.
  const edits: Edit[] = [];
  let rewrites = 0;
  const target = (key: string) => (mode === 'shell' ? `currentSession().${key}` : `session.${key}`);
  walk(sf, (n) => {
    if (identity.some((c) => contains(c, n))) return 'skip';
    if (ts.isIdentifier(n) && hookLocals.has(n.text) && isReference(n)) {
      const hook = hookLocals.get(n.text)!;
      const p = n.parent;
      if (isStatic(n)) {
        const what = p.getText();
        if (inViFactory(n)) return flag(n, `a static inside a vi.mock or vi.hoisted factory: ${what}`);
        if (mocked.has(hook.module)) return flag(n, `a static on a mocked module, which reaches the mock: ${what}`);
        if (ctx.rendersOnly) return flag(n, `a static, left by --renders-only: ${what}`);
        const early = tooEarly(n);
        if (early) return flag(n, `a static that ${early}: ${what}`);
        if (shadowed(n)) return flag(n, `a local \`session\` shadows the file session here: ${what}`);
        edits.push({ start: n.getStart(), end: n.end, text: target(hook.key) });
        rewrites++;
        return;
      }
      if (ts.isQualifiedName(p) && STATICS.has(p.right.text)) return flag(n, `a static in a type: ${snippet(p)}`);
      if (ts.isCallExpression(p) && p.expression === n) return; // the hook itself, called in a test component
      if (inTypeQuery(n) || inViFactory(n) || mocked.has(hook.module)) return;
      return flag(n, `a store hook used as a value: ${snippet(p)}`);
    }
    if (isDefaultCall(n)) {
      if (inViFactory(n)) return flag(n, 'the default session inside a vi.mock or vi.hoisted factory');
      if (ctx.rendersOnly) return flag(n, 'the default session, left by --renders-only');
      const early = tooEarly(n);
      if (early) return flag(n, `a default-session call that ${early}`);
      const decl = n.parent;
      if (ts.isVariableDeclaration(decl) && absorbed.has(decl.parent.parent)) {
        edits.push(deletion(decl.parent.parent));
        rewrites++;
        return;
      }
      if (shadowed(n)) return flag(n, 'a local `session` shadows the file session here: defaultSession()');
      edits.push({ start: n.getStart(), end: n.end, text: mode === 'shell' ? 'currentSession()' : 'session' });
      rewrites++;
      return;
    }
    if (ts.isIdentifier(n) && defaultLocals.has(n.text) && isReference(n) && !(n.parent && isDefaultCall(n.parent))) {
      flag(n, `the default session's accessor used as a value: ${snippet(n.parent)}`);
    }
  });

  // 7. Renders, in a test-mode file that has the session or gets it.
  let renders = 0;
  const helpers = new Set<string>();
  if (mode === 'test' && (rewrites > 0 || hasBlock || ctx.rendersOnly)) {
    walk(sf, (n) => {
      if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !renderLocals.has(n.expression.text)) return;
      const kind = renderLocals.get(n.expression.text)!;
      const [ui, opts] = n.arguments;
      const early = tooEarly(n);
      if (early) return flag(n, `a ${kind} that ${early}`);
      if (shadowed(n)) return flag(n, `a local \`session\` shadows the file session here: ${snippet(n)}`);
      if (!ui) return flag(n, `a ${kind} with no arguments`);
      if (!opts) {
        const at = n.arguments.end;
        const comma = n.arguments.hasTrailingComma ? ' ' : ', ';
        if (kind === 'render') {
          edits.push({ start: n.expression.getStart(), end: n.expression.end, text: 'renderInSession' });
          edits.push({ start: at, end: at, text: `${comma}session` });
          helpers.add('renderInSession');
        } else {
          edits.push({ start: at, end: at, text: `${comma}{ wrapper: ${WRAPPER} }` });
          helpers.add('wrapperFor');
        }
        renders++;
        return;
      }
      if (!ts.isObjectLiteralExpression(opts) || opts.properties.some(ts.isSpreadAssignment)) {
        return flag(n, `a ${kind} whose options aren't a plain object literal: ${snippet(n)}`);
      }
      const wrapper = opts.properties.find((p) => p.name && ts.isIdentifier(p.name) && p.name.text === 'wrapper');
      if (wrapper) {
        if (ts.isPropertyAssignment(wrapper) && wrapper.initializer.getText() === WRAPPER) return;
        return flag(n, `a ${kind} that already has a wrapper: ${snippet(n)}`);
      }
      edits.push(wrapperProperty(opts));
      helpers.add('wrapperFor');
      renders++;
    });
  }

  // 8. The session block and the imports.
  if (mode === 'test' && moduleSession && edits.length > 0) {
    flag(moduleSession, 'a module-level `session` is already declared: the file is left as it is');
    return result(mode);
  }
  const addBlock = mode === 'test' && !hasBlock && rewrites + renders > 0;
  let body: string;
  try {
    body = applyEdits(source, edits);
  } catch (err) {
    flag(sf.statements[0] ?? sf, `codemod error: ${(err as Error).message}`);
    return result(mode);
  }
  const refs = referencedNames(parse(path, body));
  const managed = new Set([...hookLocals.keys(), ...defaultLocals, ...renderLocals.keys()]);
  const isUnused = (local: string) => managed.has(local) && !refs.has(local);

  const bound = (name: string) =>
    imports.some((d) => {
      const nb = d.importClause?.namedBindings;
      return d.importClause?.name?.text === name || (!!nb && ts.isNamedImports(nb) && nb.elements.some((e) => e.name.text === name));
    });
  const namedImport = (match: (spec: string) => boolean, typeOnly: boolean) =>
    imports.find((d) => {
      const nb = d.importClause?.namedBindings;
      return match(specOf(d)) && !!nb && ts.isNamedImports(nb) && (typeOnly || !d.importClause!.isTypeOnly);
    });
  const vitestImport = namedImport((s) => s === 'vitest', false);
  const sessionImport = namedImport((s) => s === '@/session', true);
  const helperImport = namedImport((s) => HELPER_SPEC.test(s), false);
  const wanted = new Set([...(addBlock ? ['createTestSession'] : []), ...helpers]);
  const needHelpers = HELPER_NAMES.filter((name) => wanted.has(name) && !bound(name));
  const needBeforeEach = addBlock && !bound('beforeEach');
  const needSessionType = addBlock && !bound('Session');

  for (const d of imports) {
    const nb = d.importClause?.namedBindings;
    if (!nb || !ts.isNamedImports(nb)) continue;
    const keep = nb.elements.filter((el) => !isUnused(el.name.text)).map((el) => el.getText());
    const add: string[] = [];
    if (d === vitestImport && needBeforeEach) add.push('beforeEach');
    if (d === sessionImport && needSessionType) add.push(d.importClause!.isTypeOnly ? 'Session' : 'type Session');
    if (d === helperImport) add.push(...needHelpers);
    if (keep.length === nb.elements.length && add.length === 0) continue;
    const clause = d.importClause!;
    if (keep.length + add.length === 0) {
      edits.push(clause.name ? { start: clause.name.end, end: nb.end, text: '' } : deletion(d));
    } else if (keep.length === 0 && d === sessionImport && !clause.name) {
      edits.push({ start: d.getStart(), end: d.end, text: `import type { Session } from '${specOf(d)}';` });
    } else {
      edits.push({ start: nb.getStart(), end: nb.end, text: bracedList(nb, [...keep, ...add]) });
    }
  }
  for (const { stmt, pattern } of dynamicDecls) {
    const keep = pattern.elements.filter((el) => !ts.isIdentifier(el.name) || !isUnused(el.name.text));
    if (keep.length === pattern.elements.length) continue;
    if (keep.length === 0 && stmt.declarationList.declarations.length === 1) edits.push(deletion(stmt));
    else edits.push({ start: pattern.getStart(), end: pattern.end, text: bracedList(pattern, keep.map((el) => el.getText())) });
  }

  const lines: string[] = [];
  if (needBeforeEach && !vitestImport) lines.push(`import { beforeEach } from 'vitest';`);
  if (needHelpers.length > 0 && !helperImport) lines.push(`import { ${needHelpers.join(', ')} } from '${helperPath(path)}';`);
  if (needSessionType && !sessionImport) lines.push(`import type { Session } from '@/session';`);
  if (mode === 'shell' && rewrites > 0 && !bound('currentSession')) lines.push(`import { currentSession } from '@/shell/currentSession';`);
  const lastImport = imports.at(-1);
  const importAt = lastImport ? lineEnd(lastImport.end) : (sf.statements[0]?.getStart() ?? 0);
  const blockAt = header ? lineEnd(header.end) : importAt;
  const inserts = new Map<number, string>();
  const insert = (at: number, text: string) => inserts.set(at, (inserts.get(at) ?? '') + text);
  if (lines.length > 0) insert(importAt, lines.map((l) => `${l}\n`).join(''));
  if (addBlock) {
    const nextLineBlank = blockAt >= source.length || /^\r?\n/.test(source.slice(blockAt));
    insert(blockAt, `\n${BLOCK}${nextLineBlank ? '' : '\n'}`);
    for (const st of sf.statements) {
      if (isTopLevelCall(st, 'beforeEach') && st.getStart() < blockAt) {
        flag(st, 'a top-level beforeEach comes before the file session is made');
      }
    }
  }
  for (const [at, text] of inserts) edits.push({ start: at, end: at, text });

  try {
    return result(mode, applyEdits(source, edits), rewrites, renders);
  } catch (err) {
    flag(sf.statements[0] ?? sf, `codemod error: ${(err as Error).message}`);
    return result(mode);
  }

  // --- helpers over this file ---
  function lineStart(pos: number) {
    return source.lastIndexOf('\n', pos - 1) + 1;
  }
  function lineEnd(pos: number) {
    const nl = source.indexOf('\n', pos);
    return nl < 0 ? source.length : nl + 1;
  }
  /** Deletes a statement, and its line when nothing but a trailing comment shares it. */
  function deletion(node: ts.Node): Edit {
    const start = node.getStart();
    const ls = lineStart(start);
    const le = lineEnd(node.end);
    const alone = /^[ \t]*$/.test(source.slice(ls, start)) && /^[ \t]*(\/\/.*)?\r?\n?$/.test(source.slice(node.end, le));
    return alone ? { start: ls, end: le, text: '' } : { start, end: node.end, text: '' };
  }
  /** Adds `wrapper` as the first property, keeping the literal on one line or one property per line. */
  function wrapperProperty(opts: ts.ObjectLiteralExpression): Edit {
    if (opts.properties.length === 0) return { start: opts.getStart(), end: opts.end, text: `{ wrapper: ${WRAPPER} }` };
    const open = opts.getStart() + 1;
    const first = opts.properties[0].getStart();
    if (source.slice(open, first).includes('\n')) {
      return { start: open, end: open, text: `\n${source.slice(lineStart(first), first)}wrapper: ${WRAPPER},` };
    }
    return { start: open, end: open, text: open === first ? ` wrapper: ${WRAPPER}, ` : ` wrapper: ${WRAPPER},` };
  }
  /** `{ a, b }`, or one item per line when the list was written that way. */
  function bracedList(list: ts.NamedImports | ts.ObjectBindingPattern, items: string[]): string {
    if (!list.getText().includes('\n') || list.elements.length === 0) return `{ ${items.join(', ')} }`;
    const first = list.elements[0].getStart();
    const indent = source.slice(lineStart(first), first);
    const close = source.slice(lineStart(list.end - 1), list.end - 1);
    return `{\n${items.map((i) => `${indent}${i},`).join('\n')}\n${close}}`;
  }
  /** When `n` runs: while the module loads, while describe() collects, in beforeAll/afterAll, or in a test. */
  function timing(n: ts.Node): 'module' | 'collection' | 'suite' | 'test' {
    for (let p = n.parent; p; p = p.parent) {
      if (!ts.isFunctionLike(p)) continue;
      const call = p.parent;
      if (ts.isCallExpression(call) && call.arguments.some((a) => a === p)) {
        if (isDescribe(call.expression)) return 'collection';
        if (ts.isIdentifier(call.expression) && (call.expression.text === 'beforeAll' || call.expression.text === 'afterAll')) return 'suite';
      }
      return 'test';
    }
    return 'module';
  }
  function enclosingScope(n: ts.Node): ts.Node {
    if (ts.isImportSpecifier(n) || ts.isImportClause(n) || ts.isNamespaceImport(n)) return sf;
    for (let p = n.parent; p; p = p.parent) {
      if (ts.isBlock(p) || ts.isSourceFile(p) || ts.isFunctionLike(p) || ts.isCatchClause(p) || ts.isCaseBlock(p) ||
        ts.isForStatement(p) || ts.isForOfStatement(p) || ts.isForInStatement(p)) return p;
    }
    return sf;
  }
}

/** The command line. Returns the exit code. */
export interface Io {
  read(file: string): string;
  write(file: string, text: string): void;
  log(line: string): void;
}
const nodeIo: Io = {
  read: (file) => readFileSync(file, 'utf8'),
  write: (file, text) => writeFileSync(file, text),
  log: (line) => console.log(line),
};

export function run(argv: string[], io: Io = nodeIo): number {
  const options = argv.filter((a) => a.startsWith('--'));
  const files = argv.filter((a) => !a.startsWith('--'));
  if (files.length === 0 || options.some((o) => o !== '--list' && o !== '--renders-only')) {
    io.log('usage: bun scripts/codemods/tests-to-sessions.ts [--list] [--renders-only] <files…>');
    return 2;
  }
  const list = options.includes('--list');
  const ctx = loadContext({ rendersOnly: options.includes('--renders-only') });
  const modes: Record<Mode, number> = { test: 0, shell: 0, skip: 0 };
  let rewrites = 0;
  let renders = 0;
  let flaggedFiles = 0;
  let flagCount = 0;
  let written = 0;
  for (const file of files) {
    const rel = relative(ROOT, resolve(file)).split(sep).join('/');
    if (rel.startsWith('..')) throw new Error(`${file} is outside the repository`);
    const abs = join(ROOT, rel);
    const source = io.read(abs);
    const r = transform(source, rel, ctx);
    modes[r.mode]++;
    rewrites += r.rewrites;
    renders += r.renders;
    if (r.flags.length > 0) flaggedFiles++;
    flagCount += r.flags.length;
    const counts = r.mode === 'skip' ? '' : `  (${plural(r.rewrites, 'rewrite')}, ${plural(r.renders, 'render')})`;
    io.log(`${r.mode.padEnd(5)} ${rel}${counts}`);
    for (const f of r.flags) io.log(`${rel}:${f.line}: ${f.reason}`);
    if (!list && r.output !== source) {
      io.write(abs, r.output);
      written++;
    }
  }
  io.log(`${plural(rewrites, 'rewrite')}, ${plural(renders, 'render')} wrapped; ${list ? 'nothing written (--list)' : `${plural(written, 'file')} written`}`);
  io.log(`${plural(files.length, 'file')}: test ${modes.test}, shell ${modes.shell}, skip ${modes.skip}; ${plural(flaggedFiles, 'flagged file')} (${plural(flagCount, 'flag')})`);
  return 0;
}

// --- syntax helpers ---

function parse(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}
function walk(node: ts.Node, visit: (n: ts.Node) => void | 'skip'): void {
  if (visit(node) === 'skip') return;
  node.forEachChild((child) => {
    walk(child, visit);
  });
}
function contains(outer: ts.Node, inner: ts.Node): boolean {
  return inner.pos >= outer.pos && inner.end <= outer.end;
}
function specOf(d: ts.ImportDeclaration): string {
  return (d.moduleSpecifier as ts.StringLiteral).text;
}
function moduleSpec(arg: ts.Expression | undefined): string | undefined {
  if (!arg) return undefined;
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  if (ts.isCallExpression(arg) && arg.expression.kind === ts.SyntaxKind.ImportKeyword) return moduleSpec(arg.arguments[0]);
  return undefined;
}
function dynamicImportSpec(e: ts.Expression | undefined): string | undefined {
  if (!e || !ts.isAwaitExpression(e) || !ts.isCallExpression(e.expression)) return undefined;
  return e.expression.expression.kind === ts.SyntaxKind.ImportKeyword ? moduleSpec(e.expression.arguments[0]) : undefined;
}
/** The exports `const { a, b: c } = await import(…)` takes, or undefined when it binds the whole module. */
function destructuredImports(call: ts.CallExpression): string[] | undefined {
  const decl = call.parent?.parent;
  if (!ts.isAwaitExpression(call.parent) || !decl || !ts.isVariableDeclaration(decl) || !ts.isObjectBindingPattern(decl.name)) return undefined;
  return decl.name.elements.map((el) => (el.propertyName ?? el.name).getText());
}
function isTopLevelAwaitImport(call: ts.CallExpression): boolean {
  const decl = call.parent?.parent;
  return ts.isAwaitExpression(call.parent) && !!decl && ts.isVariableDeclaration(decl) && ts.isSourceFile(decl.parent.parent.parent);
}
function isViCall(e: ts.Node | undefined, name: string): e is ts.CallExpression {
  return !!e && ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ts.isIdentifier(e.expression.expression) &&
    e.expression.expression.text === 'vi' && e.expression.name.text === name;
}
function inViFactory(n: ts.Node): boolean {
  for (let p = n.parent; p; p = p.parent) {
    if (isViCall(p, 'mock') || isViCall(p, 'hoisted') || isViCall(p, 'doMock')) return true;
  }
  return false;
}
function inTypeQuery(n: ts.Node): boolean {
  for (let p = n.parent; p; p = p.parent) if (ts.isTypeQueryNode(p)) return true;
  return false;
}
function isDescribe(e: ts.Expression): boolean {
  if (ts.isIdentifier(e)) return e.text === 'describe';
  if (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) return isDescribe(e.expression); // describe.each(table)(…)
  return false;
}
function isTopLevelCall(st: ts.Statement, name: string): boolean {
  return ts.isExpressionStatement(st) && ts.isCallExpression(st.expression) && ts.isIdentifier(st.expression.expression) &&
    st.expression.expression.text === name;
}
/** `expect(…)` or `expect.soft(…)`: the start of an assertion chain. */
function isExpectRoot(n: ts.Node): n is ts.CallExpression {
  if (!ts.isCallExpression(n)) return false;
  const e = n.expression;
  return (ts.isIdentifier(e) && e.text === 'expect') || (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'expect');
}
function outermostChain(n: ts.Node): ts.Node {
  let at = n;
  while ((ts.isPropertyAccessExpression(at.parent) || ts.isCallExpression(at.parent) || ts.isAwaitExpression(at.parent)) && (at.parent as { expression: ts.Node }).expression === at) {
    at = at.parent;
  }
  return at;
}
function isSessionLet(s: ts.Statement): boolean {
  if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Let)) return false;
  const [d, ...rest] = s.declarationList.declarations;
  return rest.length === 0 && ts.isIdentifier(d.name) && d.name.text === 'session' && !d.initializer && d.type?.getText() === 'Session';
}
function isSessionHook(s: ts.Statement): boolean {
  return isTopLevelCall(s, 'beforeEach') && /\bsession\s*=\s*createTestSession\(/.test(s.getText());
}
function declaredName(n: ts.Node): string | undefined {
  if (
    (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) ||
      ts.isClassDeclaration(n) || ts.isImportSpecifier(n) || ts.isImportClause(n) || ts.isNamespaceImport(n)) &&
    n.name && ts.isIdentifier(n.name)
  ) return n.name.text;
  return undefined;
}
/** An identifier that reads a binding, not a name that declares one or a property name. */
function isReference(n: ts.Identifier): boolean {
  const p = n.parent;
  if (!p) return false;
  if ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (ts.isPropertyAccessExpression(p) ? p.name : p.right) === n) return false;
  if (
    (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) ||
      ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p) || ts.isJsxAttribute(p)) &&
    p.name === n
  ) return false;
  if (ts.isBindingElement(p) && (p.name === n || p.propertyName === n)) return false;
  if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) return false;
  if (declaredName(p) !== undefined && (p as ts.NamedDeclaration).name === n) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  return true;
}
/** The names the file reads, outside its import declarations. */
function referencedNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  walk(file, (n) => {
    if (ts.isImportDeclaration(n)) return 'skip';
    if (ts.isIdentifier(n) && isReference(n)) names.add(n.text);
  });
  return names;
}
function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let at = 0;
  for (const e of sorted) {
    if (e.start < at) throw new Error(`overlapping edits at offset ${e.start}`);
    out += source.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + source.slice(at);
}
function helperPath(path: string): string {
  const rel = posix.relative(posix.dirname(path), HELPER);
  return rel.startsWith('.') ? rel : `./${rel}`;
}
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
}
function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

if (import.meta.main) process.exitCode = run(process.argv.slice(2));
