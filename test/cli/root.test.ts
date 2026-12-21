import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

  it('the walk passes over a linked archcanvas/ and reaches the real project above', () => {
    const t = tree({ 'mono/archcanvas/main.yaml': MARKED, 'clones/archcanvas/main.yaml': MARKED, 'mono/tools/x/a.ts': '' });
    symlinkSync(join(t, 'clones/archcanvas'), join(t, 'mono/tools/archcanvas'));
    expect(findRoot(join(t, 'mono/tools/x'))).toBe(join(t, 'mono'));
  });

  it('the walk passes over a linked main.yaml, and the not-found message names what it skipped', () => {
    const t = tree({ 'real.yaml': MARKED, 'svc/archcanvas/other.yaml': '' });
    symlinkSync(join(t, 'real.yaml'), join(t, 'svc/archcanvas/main.yaml'));
    const e = failure(() => findRoot(join(t, 'svc')));
    expect(e.code).toBe('project-not-found');
    expect(e.message).toContain(`passed over ${join(t, 'svc/archcanvas/main.yaml')}: a symbolic link`);
  });

  it('the walk names an unmarked main.yaml it passed over, as after renaming the folder by hand', () => {
    const t = tree({ 'repo/archcanvas/main.yaml': 'project:\n  name: x\n', 'repo/src/a.ts': '' });
    const e = failure(() => findRoot(join(t, 'repo/src')));
    expect(e.code).toBe('project-not-found');
    expect(e.message).toContain(
      `; passed over ${join(t, 'repo/archcanvas/main.yaml')}: it has no "apiVersion: archcanvas/v1" line`,
    );
  });

  it('the walk reports a skipped linked archcanvas/', () => {
    const t = tree({ 'clones/archcanvas/main.yaml': MARKED, 'svc/a.ts': '' });
    symlinkSync(join(t, 'clones/archcanvas'), join(t, 'svc/archcanvas'));
    expect(failure(() => findRoot(join(t, 'svc'))).message).toContain(`passed over ${join(t, 'svc/archcanvas')}: a symbolic link`);
  });

  it('--root at the project folder: an unmarked main.yaml gets the marker message', () => {
    const t = tree({ 'repo/archcanvas/main.yaml': 'kind: ConfigMap\n' });
    const e = failure(() => findRoot(t, join(t, 'repo/archcanvas')));
    expect(e.message).toContain('has no "apiVersion: archcanvas/v1" line');
  });

  it('--root at a project folder whose main.yaml is a folder is project-not-found, not a raw error', () => {
    const t = tree({ 'p/archcanvas/main.yaml/x': '' });
    expect(failure(() => findRoot(t, join(t, 'p/archcanvas'))).code).toBe('project-not-found');
  });

  it('--root at a project folder whose main.yaml is a link is not followed', () => {
    const t = tree({ 'real.yaml': MARKED, 'p/archcanvas/other.yaml': '' });
    symlinkSync(join(t, 'real.yaml'), join(t, 'p/archcanvas/main.yaml'));
    const e = failure(() => findRoot(t, join(t, 'p/archcanvas')));
    expect(e.code).toBe('project-not-found');
    expect(e.message).toContain('symbolic link');
  });
});
