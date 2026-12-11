import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { CopyButton } from '@/components/ui/copy-button';

describe('CopyButton', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  afterEach(() => {
    cleanup();
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete (navigator as { clipboard?: unknown }).clipboard;
    vi.restoreAllMocks();
  });

  it('does nothing, without throwing, where the clipboard API is missing (non-HTTPS pages)', () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);
    window.addEventListener('error', onError);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<CopyButton content="kubernetes/deployment@3.0.0" />);
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'Copy' }))).not.toThrow();

    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
  });
});
