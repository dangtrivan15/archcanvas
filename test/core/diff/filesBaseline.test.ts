import { describe, it, expect } from 'vitest';
import { readFilesBaseline, readGitBaseline } from '../../../src-web/core/diff/gitBaseline';
import { InMemoryFileSystem } from '../../../src-web/platform/inMemoryFileSystem';
import type { GitProvider } from '../../../src-web/platform/git';

const main = 'nodes:\n  - id: api\n    type: compute/service\n';
const svc = 'nodes:\n  - id: worker\n    type: compute/service\n';

describe('readFilesBaseline', () => {
  it('keys canvases by file stem, with the root as __root__', () => {
    const r = readFilesBaseline({ 'archcanvas/main.yaml': main, 'archcanvas/svc.yaml': svc, 'archcanvas/other.yml': svc });
    expect([...r.canvases.keys()].sort()).toEqual(['__root__', 'other', 'svc']);
    expect([...r.yamls.keys()].sort()).toEqual(['__root__', 'other', 'svc']);
    expect(r.errors).toEqual([]);
  });

  it('reads the files of a project that extends another as patches', () => {
    const root = 'apiVersion: v1\nextends: core\nprojects: { core: { path: ../core } }\nnodes:\n  - id: api\n    displayName: Gateway\n';
    const r = readFilesBaseline({ 'archcanvas/main.yaml': root, 'archcanvas/svc.yaml': 'nodes:\n  - id: worker\n    remove: true\n' });
    expect(r.errors).toEqual([]);
    expect(r.canvases.get('__root__')!.nodes).toEqual([{ id: 'api', displayName: 'Gateway' }]);
    expect(r.canvases.get('svc')!.nodes).toEqual([{ id: 'worker', remove: true }]);
  });

  it('gives an empty canvas and an error for a file that does not parse', () => {
    const r = readFilesBaseline({ 'archcanvas/main.yaml': main, 'archcanvas/bad.yaml': 'nodes: [unclosed\n' });
    expect(r.canvases.get('bad')).toEqual({ nodes: [], edges: [], entities: [] });
    expect(r.errors.map((e) => e.canvasId)).toEqual(['bad']);
    expect(r.canvases.get('__root__')!.nodes).toHaveLength(1);
  });

  it('ignores nested, vendor and non-yaml paths', () => {
    const r = readFilesBaseline({
      'archcanvas/main.yaml': main,
      'archcanvas/sub/deep.yaml': svc,
      'archcanvas/vendor/github.com/a/b/c/archcanvas/main.yaml': svc,
      'archcanvas/notes.md': '# hi',
      'archcanvas/complete.json': '{}',
      'other/main.yaml': svc,
      'main.yaml': svc,
    });
    expect([...r.canvases.keys()]).toEqual(['__root__']);
  });

  it('reads the same files as readGitBaseline does', async () => {
    const files = { 'archcanvas/main.yaml': main, 'archcanvas/svc.yaml': svc, 'archcanvas/bad.yaml': 'nodes: [unclosed\n' };
    const fs = new InMemoryFileSystem('t');
    fs.seed(files);
    const git: GitProvider = { isRepository: async () => true, readFileAtRef: async (_ref, p) => files[p as keyof typeof files] ?? null };
    const fromGit = await readGitBaseline('HEAD', git, fs);
    const fromFiles = readFilesBaseline(files);
    expect(fromFiles.canvases).toEqual(fromGit.canvases);
    expect(fromFiles.errors).toEqual(fromGit.errors);
  });
});
