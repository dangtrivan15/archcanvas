import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { useOpenStore } from '@/shell/openStore';
import { useThemeStore } from '@/store/themeStore';
import { createTestSession, wrapperFor } from '../../helpers/session';
import type { Session } from '@/session';

// The page's open store reaches the website's session when it is built; this file only needs `open` to be called.
vi.mock('@/shell/openStore', () => {
  const state = { open: () => {} };
  return { useOpenStore: { getState: () => state, setState: (patch: Partial<typeof state>) => Object.assign(state, patch) } };
});

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

function press(key: string, opts: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean } = {}) {
  const event = new KeyboardEvent('keydown', {
    key,
    metaKey: opts.metaKey ?? false,
    ctrlKey: opts.ctrlKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
}

describe('useAppKeyboard — persistence shortcuts and browser zoom', () => {
  const originalOpen = useOpenStore.getState().open;

  afterEach(() => {
    cleanup();
    useOpenStore.setState({ open: originalOpen });
    vi.restoreAllMocks();
  });

  it('Cmd+S calls save()', () => {
    const save = vi.fn();
    session.file.setState({ save } as any);
    renderHook(() => useAppKeyboard(), { wrapper: wrapperFor(session) });

    const event = press('s', { metaKey: true });

    expect(save).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('Ctrl+O calls open()', () => {
    const open = vi.fn();
    useOpenStore.setState({ open } as any);
    renderHook(() => useAppKeyboard(), { wrapper: wrapperFor(session) });

    const event = press('o', { ctrlKey: true });

    expect(open).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves Cmd+=, Cmd+- and Cmd+0 to the browser zoom', () => {
    const setUiScale = vi.fn();
    useThemeStore.setState({ setUiScale } as any);
    renderHook(() => useAppKeyboard(), { wrapper: wrapperFor(session) });

    for (const key of ['=', '+', '-', '0']) {
      const event = press(key, { metaKey: true });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(setUiScale).not.toHaveBeenCalled();
  });
});
