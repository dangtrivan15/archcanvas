import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { act, render, screen } from '@testing-library/react';
import { useSession, type Session } from '@/session';
import { currentSession, replaceSession, subscribeCurrentSession } from '@/shell/currentSession';
import { CurrentSessionProvider } from '@/shell/CurrentSessionProvider';
import { App } from '@/App';
import { useUiStore } from '@/store/uiStore';
import { useOpenStore } from '@/shell/openStore';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { renderInShell } from '../../helpers/session';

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

  it('a listener that throws is logged, and the other listeners still run and the previous session is disposed', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = currentSession();
    const failure = new Error('listener failed');
    const offThrowing = subscribeCurrentSession(() => {
      throw failure;
    });
    const second = vi.fn();
    const offSecond = subscribeCurrentSession(second);
    const next = replaceSession();
    offThrowing();
    offSecond();
    expect(second).toHaveBeenCalledWith(next);
    expect(previous.disposed).toBe(true);
    expect(currentSession()).toBe(next);
    expect(error).toHaveBeenCalledWith('[shell] A session listener failed:', failure);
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

describe('CurrentSessionProvider', () => {
  function SessionId() {
    return createElement('p', { 'data-testid': 'session' }, useSession().id);
  }

  it('puts the current session in context, and follows a replace', () => {
    const before = currentSession();
    render(createElement(CurrentSessionProvider, null, createElement(SessionId)));
    expect(screen.getByTestId('session').textContent).toBe(before.id);

    let next: Session | undefined;
    act(() => {
      next = replaceSession();
    });

    expect(next).not.toBe(before);
    expect(screen.getByTestId('session').textContent).toBe(next!.id);
  });

  it('a swap on the start screen keeps ProjectGate mounted: only the workbench is keyed on the session', () => {
    renderInShell(createElement(App));
    const heading = screen.getByRole('heading', { name: 'ArchCanvas' });
    const before = currentSession();

    act(() => {
      replaceSession();
    });

    expect(currentSession()).not.toBe(before);
    expect(screen.getByRole('heading', { name: 'ArchCanvas' })).toBe(heading);
  });
  it('a swap that keeps the workspace shown remounts the workbench: it registers its panels again', () => {
    renderInShell(createElement(App));
    act(() => {
      currentSession().file.setState({ fs: new InMemoryFileSystem('One'), status: 'loaded' });
    });
    const register = vi.spyOn(useUiStore.getState(), 'setLeftPanelRef');
    act(() => {
      replaceSession();
      currentSession().file.setState({ fs: new InMemoryFileSystem('Two'), status: 'loaded' });
    });
    expect(register).toHaveBeenCalledWith(null);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it('⌘O on the start screen opens a project: App calls useAppKeyboard with the website\'s features', () => {
    const open = vi.spyOn(useOpenStore.getState(), 'open').mockResolvedValue(undefined as never);
    renderInShell(createElement(App));
    const e = new KeyboardEvent('keydown', { key: 'o', metaKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(e);
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });
});
