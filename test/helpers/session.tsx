import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { SessionProvider, type Session } from '@/session';

/** A wrapper for `render` / `renderHook` that puts `session` in context. */
export function wrapperFor(session: Session) {
  return ({ children }: { children: ReactNode }) => <SessionProvider session={session}>{children}</SessionProvider>;
}

/** Renders `ui` under `session`. */
export function renderInSession(ui: ReactElement, session: Session): RenderResult {
  return render(ui, { wrapper: wrapperFor(session) });
}
