import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createSession, defaultSession, type Session } from '@/session';
import { useFileStore } from '@/store/fileStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';

const M = 'archcanvas/main.yaml';
const C = 'archcanvas/cache.yaml';

const sessions: Session[] = [];
function make(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const yamlOf = (data: Record<string, unknown>) => serializeCanvas(data as any);

afterEach(() => {
  vi.useRealTimers();
  for (const s of sessions.splice(0)) s.dispose();
  defaultSession().diskSync.getState().reset();
});

describe('disk-sync store', () => {
  it('conflicts and unreadable canvases are per session', () => {
    const a = make();
    const b = make();

    a.diskSync.getState().raise('svc', 'archcanvas/svc.yaml', { content: yamlOf({ id: 'svc', type: 'compute/service' }), hash: 'h1' });
    a.diskSync.getState().raise('bad', 'archcanvas/bad.yaml', { content: 'nodes: [', hash: 'h2' });

    expect([...a.diskSync.getState().conflicts.keys()]).toEqual(['svc']);
    expect([...a.diskSync.getState().readOnly.keys()]).toEqual(['bad']);
    expect(b.diskSync.getState().conflicts.size).toBe(0);
    expect(b.diskSync.getState().readOnly.size).toBe(0);
  });

  describe('retry timer', () => {
    let fs: InMemoryFileSystem;
    const refMain = () =>
      yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'db', type: 'data/database' }, { id: 'cache', ref: 'cache.yaml' }] });
    const errorsFor = () => useFileStore.getState().project!.errors.filter((e) => e.code === 'ref-load-failed' && e.target === C);

    beforeEach(async () => {
      fs = new InMemoryFileSystem('Test');
      fs.seed({ [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'db', type: 'data/database' }] }) });
      await useFileStore.getState().openProject(memorySource(fs));
    });

    async function stageMissingRef(s: Session): Promise<void> {
      fs.seed({ [M]: refMain() });
      await s.diskSync.getState().applyBatch([{ path: M, content: await fs.readFile(M) }]);
    }

    it('a scheduled retry fires without a dispose', async () => {
      vi.useFakeTimers();
      const a = make();
      await stageMissingRef(a);
      expect(errorsFor()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(3000);
      expect(errorsFor()).toHaveLength(1);
    });

    it('a scheduled retry does not fire after dispose', async () => {
      vi.useFakeTimers();
      const a = make();
      await stageMissingRef(a);
      expect(errorsFor()).toHaveLength(0);

      a.dispose();
      await vi.advanceTimersByTimeAsync(3000);

      expect(errorsFor()).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
