import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createSession, type Session } from '@/session';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { refreshDiffAvailability, runGitDiff, toggleDiffOverlay } from '@/session/gitDiff';

const isRepository = vi.fn();
const readGitBaseline = vi.fn();
const createGitProvider = vi.fn();

vi.mock('@/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  createGitProvider: (...args: unknown[]) => createGitProvider(...args),
}));
vi.mock('@/core/diff/gitBaseline', () => ({
  readGitBaseline: (...args: unknown[]) => readGitBaseline(...args),
}));

const sessions: Session[] = [];
function fresh(): Session {
  const s = createSession();
  s.file.setState({ status: 'loaded', fs: new InMemoryFileSystem(), source: null });
  sessions.push(s);
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  isRepository.mockReset().mockResolvedValue(true);
  readGitBaseline.mockReset();
  createGitProvider.mockReset().mockImplementation(() => ({ isRepository }));
});

afterEach(() => {
  sessions.splice(0).forEach((s) => s.dispose());
  vi.useRealTimers();
});

describe('git diff per session', () => {
  it('availability is per session', async () => {
    const a = fresh();
    const b = fresh();
    await refreshDiffAvailability(a);
    expect(a.diff.getState().available).toBe(true);
    expect(b.diff.getState().available).toBe(false);
  });

  it('a failed run sets error, which clears after 5 s only while the overlay is off', async () => {
    const s = fresh();
    s.diff.setState({ available: true });
    isRepository.mockResolvedValue(false);

    await toggleDiffOverlay(s);
    expect(s.diff.getState().error).toBe('This project is not inside a git repository');
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.diff.getState().error).toBeNull();

    await toggleDiffOverlay(s);
    expect(s.diff.getState().error).not.toBeNull();
    s.diff.setState({ enabled: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.diff.getState().error).not.toBeNull();
  });

  it('dispose before the 5 s leaves the error and runs no callback', async () => {
    const s = fresh();
    s.diff.setState({ available: true });
    isRepository.mockResolvedValue(false);
    await toggleDiffOverlay(s);
    expect(vi.getTimerCount()).toBe(1);

    s.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.diff.getState().error).not.toBeNull();
  });

  it('a baseline that resolves after dispose writes nothing', async () => {
    const s = fresh();
    let resolve!: (v: unknown) => void;
    readGitBaseline.mockReturnValue(new Promise((r) => (resolve = r)));
    const run = runGitDiff(s);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.diff.getState().loading).toBe(true);

    s.dispose();
    resolve({ canvases: new Map([['root', { nodes: [], edges: [] }]]) });
    expect(await run).toBe(false);
    expect(s.diff.getState().enabled).toBe(false);
    expect(s.diff.getState().loading).toBe(true);
  });

  it('a failure in A leaves B error alone', async () => {
    const a = fresh();
    const b = fresh();
    isRepository.mockResolvedValue(false);
    await runGitDiff(a);
    expect(a.diff.getState().error).not.toBeNull();
    expect(b.diff.getState().error).toBeNull();
    expect(b.diff.getState().loading).toBe(false);
  });

  it('registers one cleanup per session across timer fire cycles', async () => {
    const s = fresh();
    s.diff.setState({ available: true });
    isRepository.mockResolvedValue(false);
    const own = vi.spyOn(s, 'own');

    await toggleDiffOverlay(s);
    await vi.advanceTimersByTimeAsync(5000);
    await toggleDiffOverlay(s);
    expect(own).toHaveBeenCalledTimes(1);

    s.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
