import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useOpenStore, setLocalStorage } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { snapshotSource } from '@/platform/projectSource';
import type { FileSystem } from '@/platform/fileSystem';
import { currentSession, replaceSession } from '@/shell/currentSession';

// Onboarding through the open store, on a view-only source. The other writers on a session of the test's own
// are in viewOnlyWriters.test.ts.

function mockStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
  };
}

function spy(fs: FileSystem) {
  const writes = [vi.spyOn(fs, 'writeFile'), vi.spyOn(fs, 'mkdir'), vi.spyOn(fs, 'deleteFile')];
  return () => writes.reduce((n, s) => n + s.mock.calls.length, 0);
}

async function snapshot(files: Record<string, string>) {
  const mem = new InMemoryFileSystem('copy');
  for (const [p, c] of Object.entries(files)) await mem.writeFile(p, c);
  const source = snapshotSource(mem, 'copy', 'A copy');
  return { source, writeCount: spy(source.fs) };
}

describe('writers on a view-only source', () => {
  beforeEach(() => {
    setLocalStorage(mockStorage());
    replaceSession();
    useOpenStore.setState({ recentProjects: [] });
  });

  afterEach(() => currentSession().dispose());

  it('completeOnboarding refuses and writes nothing', async () => {
    const { source, writeCount } = await snapshot({});
    currentSession().file.setState({ source, fs: source.fs, status: 'needs_onboarding' });
    await useOpenStore.getState().completeOnboarding('blank');
    expect(writeCount()).toBe(0);
    expect(currentSession().file.getState().status).toBe('needs_onboarding');
  });
});
