import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { useFileStore } from '@/store/fileStore';
import { useOpenStore } from '@/shell/openStore';
import { useThemeStore } from '@/store/themeStore';
import { createTestSession, wrapperFor } from '../../helpers/session';
import type { Session } from '@/session';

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
  const original = { save: useFileStore.getState().save, open: useOpenStore.getState().open };

  afterEach(() => {
    cleanup();
    session.file.setState({ save: original.save });
    useOpenStore.setState({ open: original.open });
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
