import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, dirname, resolve } from 'node:path';
import ts from 'typescript';

// The workbench is one component, mounted by the website's App and by a host page's box. A host page has
// neither `src-web/shell/` (the website's page: its start screen, its recents, its registry polling) nor
// `src-web/website/` (what the website adds to the workbench through its features). So nothing the workbench
// reaches may import from either, and there are no exceptions. The contract controller drives the workbench's
// session for a host page, and the component and the package's entry are what a host imports, so the same holds for them.
const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src-web');

const ROOTS = [
  'src-web/workbench/Workbench.tsx',
  'src-web/components/hooks/useAppKeyboard.ts',
  'src-web/embed/controller.ts',
  'src-web/embed/ArchCanvas.tsx',
  'src-web/embed/index.ts',
];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const rel = (f: string) => relative(ROOT, f).split('\\').join('/');

const FILES = new Set(walk(SRC).filter((f) => /\.tsx?$/.test(f)).map(rel));

/** The `src-web` files `source`, living at `from`, imports. Bare specifiers (packages) are ignored. */
function importsOf(from: string, source: string): string[] {
  const out: string[] = [];
  // TypeScript's own scanner: it knows a comment from a string, and finds `import`, `export … from`, `import type` and `import()`.
  for (const spec of ts.preProcessFile(source, true, true).importedFiles.map((i) => i.fileName)) {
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
const inWebsite = (f: string) => f.startsWith('src-web/website/');
/** A module the workbench must not reach. */
const forbidden = (f: string) => inShell(f) || inWebsite(f);

/** Walk from the roots through allowed modules. A forbidden module is recorded as an edge's end, and not walked into. */
function graph(read: (f: string) => string = (f) => readFileSync(join(ROOT, f), 'utf8')) {
  const reached = new Set<string>();
  const forbiddenEdges: string[] = [];
  const queue = [...ROOTS];
  while (queue.length) {
    const f = queue.pop()!;
    if (reached.has(f)) continue;
    reached.add(f);
    for (const to of importsOf(f, read(f))) {
      if (forbidden(to)) forbiddenEdges.push(`${f} -> ${to}`);
      else queue.push(to);
    }
  }
  return { reached, forbiddenEdges: [...new Set(forbiddenEdges)] };
}

const { reached, forbiddenEdges } = graph();

describe('the workbench import graph', () => {
  it('starts from modules that exist', () => {
    for (const r of ROOTS) expect(FILES.has(r), r).toBe(true);
  });

  it('never reaches `src-web/shell/`', () => {
    expect(forbiddenEdges.filter((e) => inShell(e.split(' -> ')[1]))).toEqual([]);
  });

  it('never reaches `src-web/website/`, so the workbench never imports the website\'s side', () => {
    expect(forbiddenEdges.filter((e) => inWebsite(e.split(' -> ')[1]))).toEqual([]);
  });
});

describe('the graph walker', () => {
  it('reaches a deep module, and enough of the app to mean something', () => {
    expect(reached.has('src-web/components/canvas/Canvas.tsx')).toBe(true);
    expect(reached.size).toBeGreaterThanOrEqual(250);
  });

  it('stops at a shell or website module and does not walk into it', () => {
    expect([...reached].filter(forbidden)).toEqual([]);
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

  it('finds the imports between a string holding `/*` and a later one holding `*/`: they are not a comment', () => {
    const source = [
      `const glob = '**/*.yaml';`,
      `import { a } from '@/shell/openStore';`,
      `const other = "/* not a comment";`,
      `import { b } from '@/shell/registryService';`,
      `const end = 'x */';`,
    ].join('\n');
    expect(importsOf('src-web/workbench/Fixture.tsx', source)).toEqual([
      'src-web/shell/openStore.ts',
      'src-web/shell/registryService.ts',
    ]);
  });

  it('ignores an import that sits in a comment', () => {
    const source = `// import { a } from '@/shell/openStore';\n/* import { b } from '@/shell/openStore'; */\n`;
    expect(importsOf('src-web/workbench/Fixture.tsx', source)).toEqual([]);
  });

  it('flags a shell edge or a website edge added to a reachable module', () => {
    const target = 'src-web/components/layout/RightPanel.tsx';
    expect(reached.has(target)).toBe(true);
    const read = (f: string) => {
      const real = readFileSync(join(ROOT, f), 'utf8');
      return f === target ? `import { useOpenStore } from '@/shell/openStore';\n${real}` : real;
    };
    expect(graph(read).forbiddenEdges).toContain(`${target} -> src-web/shell/openStore.ts`);
    const readWebsite = (f: string) => {
      const real = readFileSync(join(ROOT, f), 'utf8');
      return f === target ? `import { websiteFeatures } from '@/website/features';\n${real}` : real;
    };
    expect(graph(readWebsite).forbiddenEdges).toContain(`${target} -> src-web/website/features.tsx`);
  });
});
