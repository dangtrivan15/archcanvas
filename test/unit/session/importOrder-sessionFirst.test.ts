import { describe, it, expect, onTestFinished } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
// The order of these two imports is the test: the session modules load before any store module. They import the
// file store, which imports session.ts back while it is still loading.
// The wrapper is built here: the test helpers import the session modules, which would change that order.
import { createSession, SessionProvider } from '@/session';
import { useFileStore } from '@/store/fileStore';

describe('module order: session first', () => {
  it('the store hook and createSession both work', () => {
    const session = createSession();
    onTestFinished(() => session.dispose());
    const wrapper = ({ children }: { children: ReactNode }) => createElement(SessionProvider, { session, children });
    const { result } = renderHook(() => useFileStore((f) => f.status), { wrapper });
    expect(result.current).toBe('idle');
    expect(session.file).toBeDefined();
  });
});
