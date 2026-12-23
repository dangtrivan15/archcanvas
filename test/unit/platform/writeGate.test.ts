import { describe, it, expect, vi } from 'vitest';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { isWritable } from '@/platform/fileSystem';
import { ViewOnlyError, VIEW_ONLY_TEXT } from '@/platform/readOnlyFileSystem';
import { gatedFileSystem } from '@/platform/writeGate';

/** An in-memory folder with one file and one sub-folder, whose writes the test can count. */
function folder() {
  const inner = new InMemoryFileSystem('proj');
  inner.seed({ 'archcanvas/main.yaml': 'name: p\n', 'archcanvas/nodedefs/a.yaml': 'kind: NodeDef\n' });
  const writes = {
    writeFile: vi.spyOn(inner, 'writeFile'),
    mkdir: vi.spyOn(inner, 'mkdir'),
    deleteFile: vi.spyOn(inner, 'deleteFile'),
  };
  const writeCount = () => writes.writeFile.mock.calls.length + writes.mkdir.mock.calls.length + writes.deleteFile.mock.calls.length;
  return { inner, writes, writeCount };
}

describe('gatedFileSystem', () => {
  it('refuses every write while gateAllows says no, with the error a read-only file system throws', async () => {
    const { inner, writeCount } = folder();
    const gate = gatedFileSystem(inner, () => false);

    for (const attempt of [
      () => gate.writeFile('archcanvas/x.yaml', 'x'),
      () => gate.mkdir('archcanvas/new'),
      () => gate.deleteFile('archcanvas/main.yaml'),
    ]) {
      const err = await attempt().then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(ViewOnlyError);
      expect((err as Error).message).toBe(VIEW_ONLY_TEXT);
    }
    expect(writeCount()).toBe(0);
    expect(await inner.exists('archcanvas/main.yaml')).toBe(true);
    expect(await inner.exists('archcanvas/x.yaml')).toBe(false);
  });

  it('passes every write through while gateAllows says yes', async () => {
    const { inner, writes } = folder();
    const gate = gatedFileSystem(inner, () => true);

    await gate.mkdir('archcanvas/new');
    await gate.writeFile('archcanvas/x.yaml', 'x');
    await gate.deleteFile('archcanvas/main.yaml');

    expect(writes.mkdir).toHaveBeenCalledWith('archcanvas/new');
    expect(writes.writeFile).toHaveBeenCalledWith('archcanvas/x.yaml', 'x');
    expect(writes.deleteFile).toHaveBeenCalledWith('archcanvas/main.yaml');
    expect(await inner.readFile('archcanvas/x.yaml')).toBe('x');
    expect(await inner.exists('archcanvas/main.yaml')).toBe(false);
    expect(gate.refused).toEqual([]);
  });

  it('asks gateAllows on every write, never once for all', async () => {
    const { inner } = folder();
    let allowed = true;
    const gateAllows = vi.fn(() => allowed);
    const gate = gatedFileSystem(inner, gateAllows);
    expect(gateAllows).not.toHaveBeenCalled();

    await gate.writeFile('archcanvas/a.yaml', '1');
    allowed = false;
    await expect(gate.writeFile('archcanvas/b.yaml', '2')).rejects.toThrow(VIEW_ONLY_TEXT);
    allowed = true;
    await gate.writeFile('archcanvas/c.yaml', '3');

    expect(gateAllows).toHaveBeenCalledTimes(3);
    expect(await inner.exists('archcanvas/a.yaml')).toBe(true);
    expect(await inner.exists('archcanvas/b.yaml')).toBe(false);
    expect(await inner.exists('archcanvas/c.yaml')).toBe(true);
  });

  it('passes every read through, whatever gateAllows says, without asking it', async () => {
    const { inner } = folder();
    const gateAllows = vi.fn(() => false);
    const gate = gatedFileSystem(inner, gateAllows);

    expect(gate.getName()).toBe(inner.getName());
    expect(gate.getPath()).toBe(inner.getPath());
    expect(await gate.readFile('archcanvas/main.yaml')).toBe('name: p\n');
    expect(await gate.readFileBytes('archcanvas/main.yaml')).toEqual(await inner.readFileBytes('archcanvas/main.yaml'));
    expect(await gate.stat('archcanvas/main.yaml')).toEqual(await inner.stat('archcanvas/main.yaml'));
    expect(await gate.exists('archcanvas/main.yaml')).toBe(true);
    expect(await gate.listFiles('archcanvas')).toEqual(await inner.listFiles('archcanvas'));
    expect(await gate.listEntries('archcanvas')).toEqual(await inner.listEntries('archcanvas'));
    expect(await gate.listFilesRecursive('archcanvas', ['nodedefs'])).toEqual(
      await inner.listFilesRecursive('archcanvas', ['nodedefs']),
    );
    expect(gateAllows).not.toHaveBeenCalled();
  });

  it('carries no read-only flag: whether it writes is only ever the answer of the moment', () => {
    const gate = gatedFileSystem(new InMemoryFileSystem(), () => false);
    expect('readOnly' in gate).toBe(false);
    expect(isWritable(gate)).toBe(true);
  });

  it('keeps the file system it wraps as inner', () => {
    const { inner } = folder();
    expect(gatedFileSystem(inner, () => true).inner).toBe(inner);
  });

  it('lists each write it refused, so a test can see that something tried', async () => {
    const { inner } = folder();
    let allowed = false;
    const gate = gatedFileSystem(inner, () => allowed);

    await gate.writeFile('archcanvas/x.yaml', 'x').catch(() => {});
    await gate.mkdir('archcanvas/new').catch(() => {});
    allowed = true;
    await gate.writeFile('archcanvas/y.yaml', 'y');
    allowed = false;
    await gate.deleteFile('archcanvas/main.yaml').catch(() => {});

    expect(gate.refused).toEqual(['writeFile archcanvas/x.yaml', 'mkdir archcanvas/new', 'deleteFile archcanvas/main.yaml']);
  });
});
