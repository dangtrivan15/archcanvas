import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';

// The workbench is one component, mounted by the website's App today and by a host page's box later. A host page has no
// `src-web/shell/`: that folder is the website's page (its start screen, its recents, its registry polling). So nothing
// the workbench reaches may import from `shell/`. The list below is every edge that still does; the tasks that move the
// website-only UI out of the workbench remove its entries, and the list goes when it is empty.
const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src-web');

const ROOTS = ['src-web/workbench/Workbench.tsx', 'src-web/components/hooks/useAppKeyboard.ts'];

/** `'<importer> -> <shell module>'`, one per edge from the workbench's graph into the shell. */
const ALLOWED_SHELL_EDGES: string[] = [
  'src-web/components/hooks/useAppKeyboard.ts -> src-web/shell/openStore.ts',
  'src-web/components/layout/TopMenubar.tsx -> src-web/shell/openStore.ts',
  'src-web/components/shared/CommandPalette.tsx -> src-web/shell/openStore.ts',
  'src-web/components/layout/FileErrorBanner.tsx -> src-web/shell/openStore.ts',
  'src-web/components/layout/LeftToolbar.tsx -> src-web/shell/registryService.ts',
  'src-web/components/layout/StatusBar.tsx -> src-web/shell/registryService.ts',
  'src-web/components/layout/checkForUpdatesFromMenu.ts -> src-web/shell/registryService.ts',
  'src-web/components/registry/InstalledTab.tsx -> src-web/shell/registryService.ts',
  'src-web/components/registry/NodeDefDetailView.tsx -> src-web/shell/registryService.ts',
  'src-web/components/registry/RegistryPanel.tsx -> src-web/shell/registryService.ts',
];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const rel = (f: string) => relative(ROOT, f).split('\\').join('/');

const FILES = new Set(walk(SRC).filter((f) => /\.tsx?$/.test(f)).map(rel));

// `import … from 'x'`, `import 'x'`, `export … from 'x'` (multi-line included, type-only included), and `import('x')`.
const IMPORT =
  /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

/** The `src-web` files `source`, living at `from`, imports. Bare specifiers (packages) are ignored. */
function importsOf(from: string, source: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(source).matchAll(IMPORT)) {
    const spec = m[1] ?? m[2];
    let base: string;
    if (spec.startsWith('@/')) base = `src-web/${spec.slice(2)}`;
    else if (spec.startsWith('.')) base = rel(resolve(ROOT, dirname(from), spec));
    else continue;
    const hit = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) => FILES.has(c));
    if (hit) out.push(hit);
  }
  return out;
}

const inShell = (f: string) => f.startsWith('src-web/shell/');

/** Walk from the roots through non-shell modules. A shell module is recorded as an edge's end, and not walked into. */
function graph(read: (f: string) => string = (f) => readFileSync(join(ROOT, f), 'utf8')) {
  const reached = new Set<string>();
  const shellEdges: string[] = [];
  const queue = [...ROOTS];
  while (queue.length) {
    const f = queue.pop()!;
    if (reached.has(f)) continue;
    reached.add(f);
    for (const to of importsOf(f, read(f))) {
      if (inShell(to)) shellEdges.push(`${f} -> ${to}`);
      else queue.push(to);
    }
  }
  return { reached, shellEdges: [...new Set(shellEdges)] };
}

const { reached, shellEdges } = graph();

describe('the workbench import graph', () => {
  it('starts from modules that exist', () => {
    for (const r of ROOTS) expect(FILES.has(r), r).toBe(true);
  });

  it('reaches the shell only through the listed edges', () => {
    const unlisted = shellEdges.filter((e) => !ALLOWED_SHELL_EDGES.includes(e));
    expect(unlisted).toEqual([]);
  });

  it('lists only edges that still exist, so a fixed edge is removed from the list', () => {
    const gone = ALLOWED_SHELL_EDGES.filter((e) => !shellEdges.includes(e));
    expect(gone).toEqual([]);
  });

  it('never reaches the shell modules that hold the current session, directly', () => {
    const direct = ['currentSession.ts', 'CurrentSessionProvider.tsx', 'windowHooks.ts'].map((n) => `src-web/shell/${n}`);
    expect(shellEdges.filter((e) => direct.some((d) => e.endsWith(` -> ${d}`)))).toEqual([]);
  });
});

describe('the graph walker', () => {
  it('reaches a deep module, and enough of the app to mean something', () => {
    expect(reached.has('src-web/components/canvas/Canvas.tsx')).toBe(true);
    expect(reached.size).toBeGreaterThanOrEqual(250);
  });

  it('stops at a shell module and does not walk into it', () => {
    expect([...reached].filter(inShell)).toEqual([]);
  });

  it('catches a single-line, a multi-line, a type-only, a re-export and a dynamic import of a shell module', () => {
    const source = [
      `import { useOpenStore } from '@/shell/openStore';`,
      `import {`,
      `  openRecent,`,
      `  openCopy,`,
      `} from "@/shell/openStore";`,
      `import type { OpenState } from '../shell/openStore';`,
      `export { x } from '@/shell/openStore';`,
      `const lazy = () => import('@/shell/openStore');`,
      `import { Button } from '@/components/ui/Button';`,
      `import { useState } from 'react';`,
    ].join('\n');
    const found = importsOf('src-web/workbench/Fixture.tsx', source);
    expect(found.filter((f) => f === 'src-web/shell/openStore.ts')).toHaveLength(5);
    expect(found).toContain('src-web/components/ui/Button.tsx');
    expect(found).toHaveLength(6);
  });

  it('ignores an import that sits in a comment', () => {
    const source = `// import { a } from '@/shell/openStore';\n/* import { b } from '@/shell/openStore'; */\n`;
    expect(importsOf('src-web/workbench/Fixture.tsx', source)).toEqual([]);
  });

  it('flags a shell edge added to a reachable module', () => {
    const target = 'src-web/components/layout/RightPanel.tsx';
    expect(reached.has(target)).toBe(true);
    const read = (f: string) => {
      const real = readFileSync(join(ROOT, f), 'utf8');
      return f === target ? `import { useOpenStore } from '@/shell/openStore';\n${real}` : real;
    };
    expect(graph(read).shellEdges).toContain(`${target} -> src-web/shell/openStore.ts`);
  });
});
