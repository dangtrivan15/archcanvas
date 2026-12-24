import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Session } from '@/session';
import { currentSession, replaceSession, subscribeCurrentSession } from '@/shell/currentSession';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Marks a canvas dirty: the change the validation watcher re-runs on. */
function touch(session: Session) {
  session.file.setState({ dirtyCanvases: new Set([`c${Math.random()}`]) });
}

describe('currentSession', () => {
  it('returns the same session on each read, and it is not disposed', () => {
    const first = currentSession();
    expect(currentSession()).toBe(first);
    expect(first.disposed).toBe(false);
  });
});

describe('replaceSession', () => {
  it('returns a new session that is current, and disposes the previous one', () => {
    const previous = currentSession();
    const next = replaceSession();
    expect(next).not.toBe(previous);
    expect(currentSession()).toBe(next);
    expect(previous.disposed).toBe(true);
    expect(next.disposed).toBe(false);
  });

  it('tells each listener, with the new session current and the previous one not yet disposed, and the built-ins initialized', () => {
    const previous = currentSession();
    const seen: { arg: Session; current: Session; previousDisposed: boolean; builtins: number; status: string }[] = [];
    const off = subscribeCurrentSession((arg) =>
      seen.push({
        arg,
        current: currentSession(),
        previousDisposed: previous.disposed,
        status: arg.types.getState().status,
        builtins: arg.types.getState().builtinCount,
      }),
    );
    const next = replaceSession();
    off();
    expect(seen).toHaveLength(1);
    expect(seen[0].arg).toBe(next);
    expect(seen[0].current).toBe(next);
    expect(seen[0].previousDisposed).toBe(false);
    // With no project the built-ins load has no await, so it has already settled; a fresh session is 'idle'.
    expect(seen[0].status).toBe('ready');
    expect(seen[0].builtins).toBeGreaterThan(0);
    expect(previous.disposed).toBe(true);
  });

  it('starts the watchers on the new session, and the next replace stops them', async () => {
    vi.useFakeTimers();
    const first = replaceSession();
    const run = vi.fn();
    first.validation.setState({ runValidation: run as never });
    touch(first);
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(1);

    const second = replaceSession();
    expect(first.disposed).toBe(true);
    touch(first);
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(1);

    const runSecond = vi.fn();
    second.validation.setState({ runValidation: runSecond as never });
    touch(second);
    await vi.advanceTimersByTimeAsync(500);
    expect(runSecond).toHaveBeenCalledTimes(1);
  });

  it('logs a previous session whose cleanup throws, and the swap completes', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = currentSession();
    const failure = new Error('cleanup failed');
    previous.own(() => {
      throw failure;
    });
    const next = replaceSession();
    expect(currentSession()).toBe(next);
    expect(previous.disposed).toBe(true);
    expect(error).toHaveBeenCalledWith('[shell] Disposing the previous session failed:', expect.anything());
  });
});

describe('subscribeCurrentSession', () => {
  it('stops calling the listener once unsubscribed', () => {
    const listener = vi.fn();
    const off = subscribeCurrentSession(listener);
    const a = replaceSession();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toBe(a);
    off();
    replaceSession();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('notifies over a copy, so a listener that unsubscribes itself does not skip the next one', () => {
    const second = vi.fn();
    const offFirst = subscribeCurrentSession(() => offFirst());
    const offSecond = subscribeCurrentSession(second);
    replaceSession();
    expect(second).toHaveBeenCalledTimes(1);
    offSecond();
  });
});
