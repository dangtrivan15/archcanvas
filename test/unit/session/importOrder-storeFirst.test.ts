import { describe, it, expect, onTestFinished } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
// The order of these two imports is the test: a store module loads before the session modules. The file store
// imports session.ts at run time, so the session modules load inside its import, before it has finished.
// The wrapper is built here: the test helpers import the session modules, which would change that order.
import { useFileStore } from '@/store/fileStore';
import { createSession, SessionProvider } from '@/session';

describe('module order: store first', () => {
  it('the store hook and createSession both work', () => {
    const session = createSession();
    onTestFinished(() => session.dispose());
    const wrapper = ({ children }: { children: ReactNode }) => createElement(SessionProvider, { session, children });
    const { result } = renderHook(() => useFileStore((f) => f.status), { wrapper });
    expect(result.current).toBe('idle');
    expect(session.file).toBeDefined();
  });
});
