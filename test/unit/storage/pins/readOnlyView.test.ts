import { describe, it, expect } from 'vitest';
import { readOnlyView } from '@/storage/pins/readOnlyView';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { PathEscapeError } from '@/platform/pathGuard';

describe('readOnlyView', () => {
  const root = new InMemoryFileSystem('opened');
  root.seed({
    'copy/.archcanvas/main.yaml': 'm',
    'copy/.archcanvas/nodedefs/a.yaml': 'a',
    'other/x': 'secret',
    'mine.yaml': 'mine',
  });
  const view = readOnlyView(root, 'copy', 'proj');

  it('reads nested paths relative to the copy', async () => {
    expect(await view.readFile('.archcanvas/nodedefs/a.yaml')).toBe('a');
    expect(await view.readFile('./.archcanvas/main.yaml')).toBe('m');
    expect(await view.listFilesRecursive('.archcanvas')).toContain('.archcanvas/main.yaml');
  });

  it('refuses paths that leave the copy folder', async () => {
    await expect(view.readFile('../x')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(view.readFile('../other/x')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(view.readFileBytes('../mine.yaml')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(view.exists('/abs')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(view.listFiles('a/../../b')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(view.stat('a\\b')).rejects.toBeInstanceOf(PathEscapeError);
    await expect(view.listFilesRecursive('..')).rejects.toBeInstanceOf(PathEscapeError);
  });
});
