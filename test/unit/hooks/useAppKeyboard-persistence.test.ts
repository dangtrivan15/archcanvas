import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { useOpenStore } from '@/shell/openStore';
import { websiteFeatures } from '@/website/features';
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
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('Cmd+S calls the features\' save with the session', () => {
    const save = vi.fn();
    renderHook(() => useAppKeyboard({ save }), { wrapper: wrapperFor(session) });

    const event = press('s', { metaKey: true });

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(session);
    expect(event.defaultPrevented).toBe(true);
  });

  it('Ctrl+O calls the features\' open', () => {
    const open = vi.fn();
    renderHook(() => useAppKeyboard({ open }), { wrapper: wrapperFor(session) });

    const event = press('o', { ctrlKey: true });

    expect(open).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("the website's features save through the session's file store", () => {
    const save = vi.fn();
    session.file.setState({ save } as any);
    renderHook(() => useAppKeyboard(websiteFeatures), { wrapper: wrapperFor(session) });

    press('s', { metaKey: true });

    expect(save).toHaveBeenCalledTimes(1);
  });

  it('with no features, Cmd+S and Cmd+O call nothing and are left to the browser', () => {
    const save = vi.fn();
    session.file.setState({ save } as any);
    const open = vi.spyOn(useOpenStore.getState(), 'open');
    renderHook(() => useAppKeyboard({}), { wrapper: wrapperFor(session) });

    for (const key of ['s', 'o']) {
      const event = press(key, { metaKey: true });
      expect(event.defaultPrevented, key).toBe(false);
    }
    expect(save).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('leaves Cmd+=, Cmd+- and Cmd+0 to the browser zoom', () => {
    const setUiScale = vi.fn();
    useThemeStore.setState({ setUiScale } as any);
    renderHook(() => useAppKeyboard({}), { wrapper: wrapperFor(session) });

    for (const key of ['=', '+', '-', '0']) {
      const event = press(key, { metaKey: true });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(setUiScale).not.toHaveBeenCalled();
  });
});
