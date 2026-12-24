import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';
import { useAppKeyboard } from '@/components/hooks/useAppKeyboard';
import { websiteFeatures } from '@/website/features';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import { createTestSession, wrapperFor } from '../../helpers/session';

afterEach(cleanup);

describe('useAppKeyboard acts on the session in context', () => {
  it('Ctrl+S saves the provider session, not the other one', () => {
    const a = createTestSession();
    const b = createTestSession();
    const saveA = vi.fn();
    const saveB = vi.fn();
    a.file.setState({ source: memorySource(new InMemoryFileSystem('alpha')), save: saveA } as never);
    b.file.setState({ source: memorySource(new InMemoryFileSystem('beta')), save: saveB } as never);

    renderHook(() => useAppKeyboard(websiteFeatures), { wrapper: wrapperFor(b) });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));

    expect(saveB).toHaveBeenCalledTimes(1);
    expect(saveA).not.toHaveBeenCalled();
  });
});
