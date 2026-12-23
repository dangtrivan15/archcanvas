import { describe, it, expect, afterEach, vi } from 'vitest';
import { createSession, type Session } from '@/session';
import { startSessionWatchers } from '@/session/watchers';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';

const sessions: Session[] = [];
function fresh(): Session {
  const s = createSession();
  sessions.push(s);
  return s;
}

afterEach(() => {
  sessions.splice(0).forEach((s) => s.dispose());
  vi.useRealTimers();
});

/** Marks the session's project loaded, the moment its watchers start. */
function load(s: Session, fs = new InMemoryFileSystem()) {
  s.file.setState({ status: 'loaded', fs, source: null });
  return fs;
}

describe('startSessionWatchers', () => {
  it('two calls for one session start one set of watchers', () => {
    const s = fresh();
    const spy = vi.spyOn(s.file, 'subscribe');

    startSessionWatchers(s);
    const afterFirst = spy.mock.calls.length;
    startSessionWatchers(s);

    expect(afterFirst).toBeGreaterThan(0);
    expect(spy.mock.calls.length).toBe(afterFirst);
  });

  it('dispose stops the watchers: no poll tick runs after it', async () => {
    vi.useFakeTimers();
    const s = fresh();
    startSessionWatchers(s);
    load(s);
    await vi.advanceTimersByTimeAsync(3050);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    s.dispose();
    await vi.advanceTimersByTimeAsync(10000);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('a stop that throws on dispose does not keep the others from running', async () => {
    vi.useFakeTimers();
    const s = fresh();
    const subscribe = s.file.subscribe.bind(s.file);
    // The last file-store subscription made while starting is the validation watcher's, the stop that
    // used to run first on dispose; it throws after it has unsubscribed.
    let made = 0;
    vi.spyOn(s.file, 'subscribe').mockImplementation(((listener: never) => {
      const off = subscribe(listener);
      const index = made++;
      return () => {
        off();
        if (index === made - 1) throw new Error('stop failed');
      };
    }) as never);
    startSessionWatchers(s);
    load(s);
    await vi.advanceTimersByTimeAsync(3050);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    // Dispose runs every stop, then reports the first failure.
    expect(() => s.dispose()).toThrow('stop failed');
    await vi.advanceTimersByTimeAsync(10000);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('a project change after dispose re-runs no validation', () => {
    vi.useFakeTimers();
    const s = fresh();
    startSessionWatchers(s);
    s.dispose();
    const run = vi.spyOn(s.validation.getState(), 'runValidation');

    s.file.setState({ project: null, dirtyCanvases: new Set(['x']) });
    vi.advanceTimersByTime(1000);

    expect(run).not.toHaveBeenCalled();
  });

  it('auto-runs validation while the session lives', () => {
    vi.useFakeTimers();
    const s = fresh();
    startSessionWatchers(s);
    const run = vi.spyOn(s.validation.getState(), 'runValidation');

    s.file.setState({ dirtyCanvases: new Set(['x']) });
    vi.advanceTimersByTime(500);

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a disposed session starts nothing', () => {
    const s = fresh();
    s.dispose();
    const spy = vi.spyOn(s.file, 'subscribe');

    startSessionWatchers(s);

    expect(spy).not.toHaveBeenCalled();
  });

  it('two sessions each get their own set', () => {
    const a = fresh();
    const b = fresh();
    const spyB = vi.spyOn(b.file, 'subscribe');

    startSessionWatchers(a);
    expect(spyB).not.toHaveBeenCalled();
    startSessionWatchers(b);
    expect(spyB).toHaveBeenCalled();
  });
});

describe('subscribeValidationAutoRun on a disposed session', () => {
  it('stops at once instead of throwing', async () => {
    const { subscribeValidationAutoRun } = await import('@/store/validationStore');
    const s = createSession();
    s.dispose();

    let stop: (() => void) | undefined;
    expect(() => {
      stop = subscribeValidationAutoRun(s);
    }).not.toThrow();
    expect(() => stop!()).not.toThrow();
  });
});
