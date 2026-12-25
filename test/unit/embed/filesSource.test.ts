import { describe, it, expect } from 'vitest';
import { acceptFiles, createFilesSource, sameFiles } from '@/embed/filesSource';
import type { ProjectFile } from '@/embed/contract';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { PathEscapeError } from '@/platform/pathGuard';
import { ViewOnlyError } from '@/platform/readOnlyFileSystem';
import { MAX_BYTES, MAX_FILES } from '@/storage/pins/github';

const M = 'archcanvas/main.yaml';
const file = (path: string, content = 'x'): ProjectFile => ({ path, content });
const accepted = (files: readonly ProjectFile[]) => {
  const result = acceptFiles(files);
  if (!result.ok) throw new Error(`refused: ${result.message}`);
  return result.files;
};

describe('acceptFiles', () => {
  it('keeps the paths under archcanvas/, normalised, and ignores the rest', () => {
    expect(
      acceptFiles([
        file(M, 'main'),
        file('archcanvas//./orders.yaml', 'orders'),
        file('README.md'),
        file('.archcanvas/main.yaml'),
        file('archcanvas'),
        file('archcanvasx/main.yaml'),
        file('archcanvas/../secret.yaml'),
        file('/archcanvas/absolute.yaml'),
        file('C:/archcanvas/drive.yaml'),
        file('archcanvas\\windows.yaml'),
      ]),
    ).toEqual({ ok: true, files: { [M]: 'main', 'archcanvas/orders.yaml': 'orders' } });
  });

  it('takes the last of two entries for one path', () => {
    expect(accepted([file(M, 'first'), file('archcanvas/x.yaml'), file('archcanvas/./main.yaml', 'last')])).toEqual({
      [M]: 'last',
      'archcanvas/x.yaml': 'x',
    });
  });

  it(`accepts exactly ${MAX_FILES} files and refuses one more, counting only the files it keeps`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => file(`archcanvas/c${i}.yaml`));
    expect(Object.keys(accepted([...many(MAX_FILES), file('outside.yaml')]))).toHaveLength(MAX_FILES);
    const over = acceptFiles(many(MAX_FILES + 1));
    expect(over).toMatchObject({ ok: false, message: expect.stringContaining(`${MAX_FILES} files`) });
    expect((over as { message: string }).message).not.toContain('\n');
    // A refused copy carries the files it kept, so a copy handed again can be compared with it.
    expect(Object.keys(over.files)).toHaveLength(MAX_FILES + 1);
  });

  it('counts UTF-8 bytes against the byte limit, a multi-byte character at the boundary', () => {
    // 'é' is two bytes: the text is one character short of the limit and still one byte over it.
    const exactly = 'a'.repeat(MAX_BYTES - 2) + 'é';
    const over = 'a'.repeat(MAX_BYTES - 1) + 'é';
    expect(over.length).toBe(MAX_BYTES);
    expect(acceptFiles([file(M, exactly)]).ok).toBe(true);
    const refused = acceptFiles([file(M, over)]);
    expect(refused).toEqual({ ok: false, files: { [M]: over }, message: expect.stringContaining('20 MB') });
    expect((refused as { message: string }).message).not.toContain('\n');
    // The limit is over every kept file together.
    expect(acceptFiles([file(M, 'a'.repeat(MAX_BYTES / 2)), file('archcanvas/b.yaml', 'b'.repeat(MAX_BYTES / 2 + 1))]).ok).toBe(false);
  });
});

describe('sameFiles', () => {
  const a = accepted([file(M, 'main'), file('archcanvas/orders.yaml', 'orders')]);

  it('is true for one copy, and for a copy handed in another order', () => {
    expect(sameFiles(a, a)).toBe(true);
    expect(sameFiles(null, null)).toBe(true);
    expect(sameFiles(a, accepted([file('archcanvas/orders.yaml', 'orders'), file(M, 'main')]))).toBe(true);
  });

  it('is false for one changed content, another path, or nothing held', () => {
    expect(sameFiles(a, accepted([file(M, 'main'), file('archcanvas/orders.yaml', 'orders v2')]))).toBe(false);
    expect(sameFiles(a, accepted([file(M, 'main'), file('archcanvas/payments.yaml', 'orders')]))).toBe(false);
    expect(sameFiles(a, accepted([file(M, 'main')]))).toBe(false);
    expect(sameFiles(null, a)).toBe(false);
    expect(sameFiles(a, null)).toBe(false);
  });
});

describe('createFilesSource', () => {
  it('is a read-only memory source that is never written and never watched', async () => {
    const { mem, source } = createFilesSource();
    expect(source.kind).toBe('memory');
    expect(source.capabilities.write).toBe(false);
    expect(source.capabilities.watch).toBe(false);
    mem.replaceAll({ [M]: 'main' });
    expect(await source.fs.readFile(M)).toBe('main');
    await expect(source.fs.writeFile(M, 'changed')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(source.fs.deleteFile(M)).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(source.fs.mkdir('archcanvas/new')).rejects.toBeInstanceOf(ViewOnlyError);
    expect(await mem.readFile(M)).toBe('main');
  });
});

describe('InMemoryFileSystem.replaceAll', () => {
  it('swaps the whole contents: files that are gone are dropped, paths are normalised', () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ [M]: 'v1', 'archcanvas/gone.yaml': 'gone' });
    fs.replaceAll({ 'archcanvas/./main.yaml': 'v2', 'archcanvas//new.yaml': 'new' });
    expect(fs.getAll()).toEqual({ [M]: 'v2', 'archcanvas/new.yaml': 'new' });
  });

  it('changes nothing when a path would leave the root', () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ [M]: 'v1' });
    expect(() => fs.replaceAll({ 'archcanvas/a.yaml': 'a', '../outside.yaml': 'x' })).toThrow(PathEscapeError);
    expect(fs.getAll()).toEqual({ [M]: 'v1' });
  });

  it('drops a failing write path whose file is gone', async () => {
    const fs = new InMemoryFileSystem();
    fs.seed({ [M]: 'v1', 'archcanvas/a.yaml': 'a' });
    fs.failOnWrite(M);
    fs.failOnWrite('archcanvas/a.yaml');
    fs.replaceAll({ [M]: 'v2' });
    await expect(fs.writeFile(M, 'v3')).rejects.toThrow('Simulated write failure');
    fs.replaceAll({ [M]: 'v2', 'archcanvas/a.yaml': 'a' });
    await expect(fs.writeFile('archcanvas/a.yaml', 'a2')).resolves.toBeUndefined();
  });
});
