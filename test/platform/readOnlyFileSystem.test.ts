import { describe, it, expect, vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { isWritable } from '@/platform/fileSystem';
import { readOnlyFileSystem, ViewOnlyError } from '@/platform/readOnlyFileSystem';
import { readOnlyView } from '@/storage/pins/readOnlyView';

describe('readOnlyFileSystem', () => {
  it('rejects every write', async () => {
    const mem = new InMemoryFileSystem('p');
    const write = vi.spyOn(mem, 'writeFile');
    const mkdir = vi.spyOn(mem, 'mkdir');
    const del = vi.spyOn(mem, 'deleteFile');
    const ro = readOnlyFileSystem(mem);
    await expect(ro.writeFile('a', 'x')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(ro.mkdir('d')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(ro.deleteFile('a')).rejects.toBeInstanceOf(ViewOnlyError);
    await expect(ro.writeFile('a', 'x')).rejects.toThrow('This project is view only.');
    expect(write).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it('forwards every read', async () => {
    const mem = new InMemoryFileSystem('p');
    await mem.writeFile('d/a.txt', 'hello');
    await mem.writeFile('d/x/b.txt', 'b');
    const ro = readOnlyFileSystem(mem);
    expect(await ro.readFile('d/a.txt')).toBe('hello');
    expect(await ro.readFileBytes('d/a.txt')).toEqual(await mem.readFileBytes('d/a.txt'));
    expect(await ro.stat('d/a.txt')).toEqual(await mem.stat('d/a.txt'));
    expect(await ro.exists('d/a.txt')).toBe(true);
    expect(await ro.listFiles('d')).toEqual(await mem.listFiles('d'));
    expect(await ro.listEntries('d')).toEqual(await mem.listEntries('d'));
    expect(await ro.listFilesRecursive('d', ['x'])).toEqual(await mem.listFilesRecursive('d', ['x']));
    expect(ro.getName()).toBe('p');
    expect(ro.getPath()).toBe(mem.getPath());
  });
});

describe('isWritable', () => {
  it('is false for both read-only wrappers and true for a plain file system', () => {
    const mem = new InMemoryFileSystem();
    expect(isWritable(readOnlyFileSystem(mem))).toBe(false);
    expect(isWritable(readOnlyView(mem, 'd', 'n'))).toBe(false);
    expect(isWritable(mem)).toBe(true);
  });
});
