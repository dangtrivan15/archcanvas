import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { ROOT_CANVAS_KEY } from '@/storage/fileResolver';
import { useLateTypesRefit } from '@/components/canvas/hooks/useLateTypesRefit';
import { createTestSession, wrapperFor } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

// The open stops waiting for the project's own types after a limit, so a canvas can be drawn,
// and framed, before they arrive. When they do, the canvas is fitted once more, but only if the
// person hasn't moved the viewport or left the canvas since.

const arrive = () => act(() => session.types.setState({ status: 'ready' }));

describe('useLateTypesRefit', () => {
  beforeEach(() => {
    session.types.setState({ status: 'loading' });
    session.navigation.setState({ currentCanvasId: ROOT_CANVAS_KEY });
  });

  it('refits when the types arrive on an untouched viewport', () => {
    const refit = vi.fn();
    renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    arrive();
    expect(refit).toHaveBeenCalledTimes(1);
  });

  it('does not refit after the person panned or zoomed', () => {
    const refit = vi.fn();
    const { result } = renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    act(() => result.current.onMoveStart(new MouseEvent('mousedown')));
    arrive();
    expect(refit).not.toHaveBeenCalled();
  });

  it("a move the app makes itself (a fit has no event) doesn't count", () => {
    const refit = vi.fn();
    const { result } = renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    act(() => result.current.onMoveStart(null));
    arrive();
    expect(refit).toHaveBeenCalledTimes(1);
  });

  it('does not refit after the zoom controls moved the viewport', () => {
    const refit = vi.fn();
    const { result } = renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    act(() => result.current.touched());
    arrive();
    expect(refit).not.toHaveBeenCalled();
  });

  it('does not refit after the person entered another canvas', () => {
    const refit = vi.fn();
    renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    act(() => session.navigation.setState({ currentCanvasId: 'svc' }));
    arrive();
    expect(refit).not.toHaveBeenCalled();
  });

  it('does nothing when the types were there before the canvas was drawn', () => {
    session.types.setState({ status: 'ready' });
    const refit = vi.fn();
    renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    act(() => session.types.setState({ status: 'ready', registry: null }));
    expect(refit).not.toHaveBeenCalled();
  });

  it('refits once: a later reload of the types leaves the viewport alone', () => {
    const refit = vi.fn();
    renderHook(() => useLateTypesRefit(refit), { wrapper: wrapperFor(session) });
    arrive();
    act(() => session.types.setState({ status: 'ready', registry: null }));
    expect(refit).toHaveBeenCalledTimes(1);
  });
});
