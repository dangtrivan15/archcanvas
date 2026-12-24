import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createSession, type Session } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { serializeCanvas } from '@/storage/yamlCodec';
import { createTestSession } from '../../helpers/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const M = 'archcanvas/main.yaml';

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
  session.diskSync.getState().reset();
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

    beforeEach(() => {
      fs = new InMemoryFileSystem('Test');
      fs.seed({ [M]: yamlOf({ apiVersion: 'archcanvas/v1', project: { name: 'Test' }, nodes: [{ id: 'db', type: 'data/database' }] }) });
    });

    /** A session with the project open in its own file store. */
    async function opened(): Promise<Session> {
      const s = make();
      await s.file.getState().openProject(memorySource(fs));
      return s;
    }

    async function stageMissingRef(s: Session): Promise<void> {
      fs.seed({ [M]: refMain() });
      await s.diskSync.getState().applyBatch([{ path: M, content: await fs.readFile(M) }]);
    }

    const failures = (s: Session) =>
      (s.file.getState().project?.errors ?? []).filter((e) => e.code === 'ref-load-failed' && e.target === 'archcanvas/cache.yaml');

    it('a scheduled retry fires without a dispose, and lands in its own session', async () => {
      const a = await opened();
      const b = await opened();
      vi.useFakeTimers();
      await stageMissingRef(a);
      expect(failures(a)).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(3000);

      expect(failures(a)).toHaveLength(1);
      expect(failures(b)).toHaveLength(0);
    });

    it('a scheduled retry does not fire after dispose', async () => {
      const a = await opened();
      vi.useFakeTimers();
      await stageMissingRef(a);

      a.dispose();
      await vi.advanceTimersByTimeAsync(3000);

      expect(failures(a)).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('session file names', () => {
  it('a name noted in one session is not taken in another', () => {
    const a = make();
    const b = make();
    a.files.note('archcanvas/svc.yaml');
    expect(a.files.has('SVC.yaml')).toBe(true);
    expect(b.files.has('svc.yaml')).toBe(false);
    a.files.clear();
    expect(a.files.has('svc.yaml')).toBe(false);
  });
});
