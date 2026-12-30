// The `@archcanvas/react` package build: which imports stay external, the manifest, and the declaration files.
// Vite loads this from a config file, where the `@` alias doesn't exist: imports are relative. It has no top-level
// effects, so importing it costs nothing.
import type { Plugin } from 'vite';
import ts from 'typescript';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';

/** What a host provides: the package imports these and never bundles them. */
export const PEERS: Readonly<Record<string, string>> = {
  react: '^19.2',
  'react-dom': '^19.2',
  '@xyflow/react': '^12.10',
};

/** True for a peer's name or any path under it (`react/jsx-runtime`). */
export function isPeerImport(id: string): boolean {
  return Object.keys(PEERS).some((peer) => id === peer || id.startsWith(`${peer}/`));
}

/** The only declaration files the package ships: the entry, the component and the contract. */
export const DECLARATION_FILES = ['index.d.ts', 'ArchCanvas.d.ts', 'contract.d.ts'] as const;

export function packageManifest(root: { version: string }): Record<string, unknown> {
  return {
    name: '@archcanvas/react',
    version: root.version,
    description: 'ArchCanvas as a React component: a sized box that shows an ArchCanvas project, in view mode.',
    license: 'Elastic-2.0 OR AGPL-3.0-only',
    private: true,
    type: 'module',
    exports: { '.': { types: './index.d.ts', import: './index.js' }, './package.json': './package.json' },
    module: './index.js',
    types: './index.d.ts',
    files: ['index.js', 'chunks', ...DECLARATION_FILES, 'README.md', 'LICENSE', 'LICENSE-AGPL'],
    peerDependencies: { ...PEERS },
    repository: { type: 'git', url: 'https://github.com/dangtrivan15/archcanvas' },
  };
}

/** `from '…'`, `import('…')` and `import '…'`. */
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\2/g;

/**
 * Walks the declarations from `index.d.ts`. A bare import must be a peer, a relative one must be a file the
 * closure holds; anything else (the app's own types, a library) would leave the package pointing at nothing.
 * Relative specifiers come back with `.js`, which is how a host's `moduleResolution: node16` reads them.
 */
export function declarationClosure(read: (name: string) => string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const queue = ['index.d.ts'];
  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (out.has(name)) continue;
    const text = read(name);
    if (text === undefined) throw new Error(`declaration closure: ${name} is missing`);
    if (/^\s*\/\/\/\s*<reference/m.test(text)) {
      throw new Error(`declaration closure: ${name} has a triple-slash reference, which the package can't resolve`);
    }
    out.set(
      name,
      text.replace(SPECIFIER, (whole, lead: string, quote: string, spec: string) => {
        if (spec.startsWith('./') && !spec.slice(2).includes('/')) {
          const target = `${spec.slice(2)}.d.ts`;
          if (read(target) === undefined) {
            throw new Error(`declaration closure: ${name} imports '${spec}', but ${target} is missing`);
          }
          queue.push(target);
          return `${lead}${quote}${spec}.js${quote}`;
        }
        if (isPeerImport(spec)) return whole;
        throw new Error(`declaration closure: ${name} imports '${spec}', which the package can't resolve`);
      }),
    );
  }
  return out;
}

function emitEmbedDeclarations(root: string): Map<string, string> {
  const configPath = join(root, 'tsconfig.json');
  const raw = ts.readConfigFile(configPath, ts.sys.readFile);
  if (raw.error) throw new Error(ts.flattenDiagnosticMessageText(raw.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, root);
  const options: ts.CompilerOptions = { ...parsed.options, declaration: true, emitDeclarationOnly: true, noEmit: false };
  const ambient = ts.sys.readDirectory(join(root, 'src-web'), ['.d.ts']);
  const program = ts.createProgram([join(root, 'src-web/embed/index.ts'), ...ambient], options);
  const embedDir = resolve(root, 'src-web/embed');
  const emitted = new Map<string, string>();
  const result = program.emit(undefined, (file, text) => {
    if (file.endsWith('.d.ts') && resolve(dirname(file)) === embedDir) {
      emitted.set(basename(file), text);
    }
  }, undefined, true);
  const diagnostics = [...result.diagnostics, ...program.getDeclarationDiagnostics()];
  if (diagnostics.length > 0) {
    throw new Error(
      `declaration emit failed:\n${ts.formatDiagnostics(diagnostics, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => embedDir,
        getNewLine: () => '\n',
      })}`,
    );
  }
  return emitted;
}

/** Build-only: after the bundle is written, puts the declarations, the manifest, the README and both license files beside it. */
export function libPackage(opts: { root: string; outDir: string }): Plugin {
  return {
    name: 'archcanvas-lib-package',
    apply: 'build',
    closeBundle() {
      const emitted = emitEmbedDeclarations(opts.root);
      const closure = declarationClosure((name) => emitted.get(name));
      const keys = [...closure.keys()].sort();
      const expected = [...DECLARATION_FILES].sort();
      if (keys.join() !== expected.join()) {
        throw new Error(`declaration closure is ${keys.join(', ')}; expected ${expected.join(', ')}`);
      }
      mkdirSync(opts.outDir, { recursive: true });
      for (const [name, text] of closure) writeFileSync(join(opts.outDir, name), text);
      const { version } = JSON.parse(readFileSync(join(opts.root, 'package.json'), 'utf8')) as { version: string };
      writeFileSync(join(opts.outDir, 'package.json'), JSON.stringify(packageManifest({ version }), null, 2) + '\n');
      for (const file of ['LICENSE', 'LICENSE-AGPL']) copyFileSync(join(opts.root, file), join(opts.outDir, file));
      copyFileSync(resolve(opts.root, 'src-web/embed/README.md'), join(opts.outDir, 'README.md'));
    },
  };
}
