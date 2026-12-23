import { describe, it, expect } from 'vitest';
import { WebFileSystem } from '@/platform/webFileSystem';

/**
 * A directory handle that fails the way Chromium and WebKit do: a lookup under a name of the
 * other kind is a TypeMismatchError, a missing name is a NotFoundError. `denied` names fail
 * with NotAllowedError, as a revoked permission does.
 */
type Tree = { [name: string]: string | Tree };

function handle(name: string, tree: Tree, denied: string[] = []): FileSystemDirectoryHandle {
  const lookup = (child: string, kind: 'file' | 'directory') => {
    if (denied.includes(child)) throw new DOMException('denied', 'NotAllowedError');
    if (!(child in tree)) throw new DOMException(`no ${child}`, 'NotFoundError');
    const isFile = typeof tree[child] === 'string';
    if (isFile !== (kind === 'file')) throw new DOMException(`${child} is the other kind`, 'TypeMismatchError');
    return tree[child];
  };
  return {
    kind: 'directory',
    name,
    async getFileHandle(child: string) {
      const text = lookup(child, 'file') as string;
      return { kind: 'file', name: child, getFile: async () => new File([text], child, { lastModified: 7 }) };
    },
    async getDirectoryHandle(child: string) {
      return handle(child, lookup(child, 'directory') as Tree, denied);
    },
  } as unknown as FileSystemDirectoryHandle;
}

const fs = (denied: string[] = []) =>
  new WebFileSystem(handle('repo', { '.git': { HEAD: 'ref: refs/heads/main\n' }, 'notes.txt': 'hello' }, denied));

describe('WebFileSystem.stat', () => {
  it('reports a folder as a directory', async () => {
    expect(await fs().stat('.git')).toEqual({ type: 'directory', size: 0, mtimeMs: 0 });
  });

  it('reports a file with its size and time', async () => {
    expect(await fs().stat('notes.txt')).toEqual({ type: 'file', size: 5, mtimeMs: 7 });
    expect(await fs().stat('.git/HEAD')).toEqual({ type: 'file', size: 21, mtimeMs: 7 });
  });

  it('reports a missing name as ENOENT', async () => {
    await expect(fs().stat('missing')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('passes on any other failure', async () => {
    await expect(fs(['notes.txt']).stat('notes.txt')).rejects.toMatchObject({ name: 'NotAllowedError' });
  });
});
