import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findRoot } from '../../src-cli/project';
import { CliError } from '../../src-cli/output';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const MARKED = 'apiVersion: archcanvas/v1\nproject:\n  name: x\n';

function tree(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'archcanvas-root-')));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function failure(fn: () => unknown): CliError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CliError);
    return e as CliError;
  }
  throw new Error('expected findRoot to throw');
}

describe('findRoot', () => {
  it('walks up to the folder whose archcanvas/main.yaml is marked', () => {
    const t = tree({ 'repo/archcanvas/main.yaml': MARKED, 'repo/src/deep/a.ts': '' });
    expect(findRoot(join(t, 'repo/src/deep'))).toBe(join(t, 'repo'));
  });

  it('is not fooled by a sibling archcanvas/ folder with no main.yaml', () => {
    const t = tree({ 'archcanvas/README.md': 'a clone', 'svc/a.ts': '' });
    expect(failure(() => findRoot(join(t, 'svc'))).code).toBe('project-not-found');
  });

  it('passes over a deployment-style archcanvas/main.yaml below the real project', () => {
    const t = tree({
      'repo/archcanvas/main.yaml': MARKED,
      'repo/deploy/archcanvas/main.yaml': 'apiVersion: v1\nkind: ConfigMap\n',
    });
    expect(findRoot(join(t, 'repo/deploy'))).toBe(join(t, 'repo'));
  });

  it('accepts --root at a repo folder that is itself named archcanvas', () => {
    const t = tree({ 'archcanvas/archcanvas/main.yaml': MARKED });
    expect(findRoot(t, join(t, 'archcanvas'))).toBe(join(t, 'archcanvas'));
  });

  it('accepts --root at the project folder itself, and returns its parent', () => {
    const t = tree({ 'repo/archcanvas/main.yaml': MARKED });
    expect(findRoot(t, join(t, 'repo/archcanvas'))).toBe(join(t, 'repo'));
  });

  it('rejects --root whose main.yaml lacks the marker, naming the missing line', () => {
    const t = tree({ 'x/archcanvas/main.yaml': 'apiVersion: v1\nkind: ConfigMap\n' });
    const e = failure(() => findRoot(t, join(t, 'x')));
    expect(e.code).toBe('project-not-found');
    expect(e.message).toContain('has no "apiVersion: archcanvas/v1" line');
  });
});
