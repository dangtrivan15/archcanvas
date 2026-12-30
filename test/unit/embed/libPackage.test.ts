import { describe, it, expect } from 'vitest';
import { DECLARATION_FILES, PEERS, declarationClosure, isPeerImport, packageManifest } from '@/embed/libPackage';

describe('packageManifest', () => {
  it('is the published package, at the root version', () => {
    expect(packageManifest({ version: '1.2.3' })).toEqual({
      name: '@archcanvas/react',
      version: '1.2.3',
      description: 'ArchCanvas as a React component: a sized box that shows an ArchCanvas project, in view mode.',
      license: 'Elastic-2.0 OR AGPL-3.0-only',
      private: true,
      type: 'module',
      exports: { '.': { types: './index.d.ts', import: './index.js' }, './package.json': './package.json' },
      module: './index.js',
      types: './index.d.ts',
      files: ['index.js', 'chunks', 'index.d.ts', 'ArchCanvas.d.ts', 'contract.d.ts', 'README.md', 'LICENSE', 'LICENSE-AGPL'],
      peerDependencies: { react: '^19.2', 'react-dom': '^19.2', '@xyflow/react': '^12.10' },
      repository: { type: 'git', url: 'https://github.com/dangtrivan15/archcanvas' },
    });
  });
  it('PEERS names the three peers', () => {
    expect(Object.keys(PEERS)).toEqual(['react', 'react-dom', '@xyflow/react']);
  });
});

describe('isPeerImport', () => {
  it('is true for a peer and its subpaths', () => {
    for (const id of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@xyflow/react']) {
      expect(isPeerImport(id), id).toBe(true);
    }
  });
  it('is false for everything else', () => {
    for (const id of ['react-router', '@xyflow/system', 'zod', './contract']) {
      expect(isPeerImport(id), id).toBe(false);
    }
  });
});

describe('declarationClosure', () => {
  const files: Record<string, string> = {
    'index.d.ts': "export { A } from './ArchCanvas';\nexport type { P } from './contract';",
    'ArchCanvas.d.ts':
      "import { type Ref } from 'react';\nimport type { P } from './contract';\nexport declare function A(p: P & { ref?: Ref<unknown> }): import(\"react/jsx-runtime\").JSX.Element;",
    'contract.d.ts': "import type { CSSProperties } from 'react';",
  };
  const read = (name: string) => files[name];

  it('returns the three files, relative specifiers rewritten with .js, bare ones left', () => {
    const out = declarationClosure(read);
    expect([...out.keys()].sort()).toEqual([...DECLARATION_FILES].sort());
    expect(out.get('index.d.ts')).toContain("from './ArchCanvas.js'");
    expect(out.get('index.d.ts')).toContain("from './contract.js'");
    expect(out.get('ArchCanvas.d.ts')).toContain("from './contract.js'");
    expect(out.get('ArchCanvas.d.ts')).toContain("from 'react'");
    expect(out.get('ArchCanvas.d.ts')).toContain('import("react/jsx-runtime")');
    expect(out.get('contract.d.ts')).toBe(files['contract.d.ts']);
  });

  it('throws, naming the file and the specifier, on a bare import that is not a peer', () => {
    expect(() =>
      declarationClosure((n) => (n === 'contract.d.ts' ? "import type { Node } from 'zod';" : files[n])),
    ).toThrow(/contract\.d\.ts.*zod/);
  });
  it('throws, naming the file, on a triple-slash reference', () => {
    expect(() =>
      declarationClosure((n) => (n === 'contract.d.ts' ? '/// <reference types="node" />\nexport {};' : files[n])),
    ).toThrow(/contract\.d\.ts.*triple-slash/);
  });
  it('throws on a relative import that leaves the closure', () => {
    expect(() =>
      declarationClosure((n) => (n === 'contract.d.ts' ? "import type { N } from '../core/model';" : files[n])),
    ).toThrow(/contract\.d\.ts.*\.\.\/core\/model/);
  });
  it('throws on a relative import whose file is missing', () => {
    expect(() =>
      declarationClosure((n) => (n === 'contract.d.ts' ? "import type { N } from './gone';" : files[n])),
    ).toThrow(/contract\.d\.ts.*\.\/gone/);
  });
});
