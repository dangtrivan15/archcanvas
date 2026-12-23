import { describe, it, expect, vi } from 'vitest';
import { createStore } from 'zustand';
import { createSession, type Session } from '@/session';
import { lazy } from '@/session/session';

// A pass-through spy: every store is still real, and the test can count when one is built.
vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>();
  return { ...actual, createStore: vi.fn(actual.createStore) };
});

const SIZE = { width: 140, height: 60 };

describe('createSession', () => {
  it('two sessions hold independent tool, clipboard, pin-action and node-size state', () => {
    const a = createSession();
    const b = createSession();

    a.tool.getState().setMode('pan');
    a.clipboard.getState().setPayload({ nodes: [], edges: [], sourceCanvasId: 'c' });
    a.pinAction.getState().setError('failed');
    a.nodeSize.getState().record('c', [['n', SIZE]]);

    expect(a.tool.getState().mode).toBe('pan');
    expect(a.clipboard.getState().payload).not.toBeNull();
    expect(a.pinAction.getState().error).toBe('failed');
    expect(a.nodeSize.getState().sizes.get('c')?.get('n')).toEqual(SIZE);

    expect(b.tool.getState().mode).toBe('select');
    expect(b.clipboard.getState().payload).toBeNull();
    expect(b.pinAction.getState().error).toBeNull();
    expect(b.nodeSize.getState().sizes.size).toBe(0);
  });

  it('a store is built on first access', () => {
    const build = vi.mocked(createStore);
    build.mockClear();

    const s = createSession();
    expect(build).not.toHaveBeenCalled();

    const tool = s.tool;
    expect(build).toHaveBeenCalledTimes(1);
    expect(s.tool).toBe(tool);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('dispose runs owned cleanups once, newest first', () => {
    const s = createSession();
    const log: number[] = [];
    s.own(() => log.push(1));
    s.own(() => log.push(2));

    expect(s.disposed).toBe(false);
    s.dispose();
    s.dispose();

    expect(log).toEqual([2, 1]);
    expect(s.disposed).toBe(true);
  });

  it('a throwing cleanup does not skip the rest, and dispose rethrows the first error', () => {
    const s = createSession();
    const log: string[] = [];
    s.own(() => log.push('oldest'));
    s.own(() => {
      throw new Error('thrown second');
    });
    s.own(() => {
      throw new Error('thrown first');
    });

    expect(() => s.dispose()).toThrow('thrown first');
    expect(log).toEqual(['oldest']);
    expect(s.disposed).toBe(true);
  });

  it('own after dispose runs the cleanup at once', () => {
    const s = createSession();
    s.dispose();
    const stop = vi.fn();

    s.own(stop);

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('a released stop is not run by dispose', () => {
    const s = createSession();
    const stop = vi.fn();
    const release = s.own(stop);

    release();
    s.dispose();

    expect(stop).not.toHaveBeenCalled();
  });

  it('releasing twice is harmless and leaves the other stops in place', () => {
    const s = createSession();
    const a = vi.fn();
    const b = vi.fn();
    const release = s.own(a);
    s.own(b);

    release();
    release();
    s.dispose();

    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('releasing one of two identical stops removes only that entry', () => {
    const s = createSession();
    const stop = vi.fn();
    const first = s.own(stop);
    s.own(stop);

    first();
    first();
    s.dispose();

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('releasing after dispose is a no-op, and own after dispose returns a no-op release', () => {
    const s = createSession();
    const stop = vi.fn();
    const release = s.own(stop);
    s.dispose();
    release();
    expect(stop).toHaveBeenCalledTimes(1);

    const late = vi.fn();
    const lateRelease = s.own(late);
    lateRelease();
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('ids are unique', () => {
    const ids = new Set(Array.from({ length: 5 }, () => createSession().id));
    expect(ids.size).toBe(5);
  });

  it('a store that reads itself while being built throws an error naming it', () => {
    const s = {} as Session;
    lazy(s, 'tool', () => s.tool);

    expect(() => s.tool).toThrow(/"tool".*while it was being built/);
  });
});
