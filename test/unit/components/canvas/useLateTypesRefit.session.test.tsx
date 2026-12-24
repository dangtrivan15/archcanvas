import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useLateTypesRefit } from '@/components/canvas/hooks/useLateTypesRefit';
import { createTestSession, wrapperFor } from '../../../helpers/session';

describe('useLateTypesRefit watches the session in context', () => {
  it('refits when the provider session types arrive, not when the other session types do', () => {
    const a = createTestSession();
    const b = createTestSession();
    a.types.setState({ status: 'loading' });
    b.types.setState({ status: 'loading' });
    const refit = vi.fn();
    renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(b) });

    act(() => a.types.setState({ status: 'ready' }));
    expect(refit).not.toHaveBeenCalled();

    act(() => b.types.setState({ status: 'ready' }));
    expect(refit).toHaveBeenCalledTimes(1);
  });
});
