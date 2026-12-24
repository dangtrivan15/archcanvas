import { describe, it, expect, vi } from 'vitest';
import { createSession, registerCanvasCommands, sendToCanvas } from '@/session';

describe('canvas commands', () => {
  it('reach only the session they were sent on', () => {
    const a = createSession();
    const b = createSession();
    const toA = vi.fn();
    const toB = vi.fn();
    registerCanvasCommands(a.view, toA);
    registerCanvasCommands(b.view, toB);

    expect(sendToCanvas(b, { type: 'auto-layout' })).toBe(true);
    // B changed first, so A staying silent is a result and not an unwired handler.
    expect(toB).toHaveBeenCalledWith({ type: 'auto-layout' });
    expect(toA).not.toHaveBeenCalled();

    expect(sendToCanvas(a, { type: 'open-palette', prefix: '+' })).toBe(true);
    expect(toA).toHaveBeenCalledWith({ type: 'open-palette', prefix: '+' });
    expect(toB).toHaveBeenCalledTimes(1);
  });

  it('report false when no canvas is registered', () => {
    expect(sendToCanvas(createSession(), { type: 'fit-view' })).toBe(false);
  });

  it('are cleared by dispose', () => {
    const session = createSession();
    const handle = vi.fn();
    registerCanvasCommands(session.view, handle);
    session.dispose();
    expect(session.view.command).toBeNull();
    expect(sendToCanvas(session, { type: 'fit-view' })).toBe(false);
    expect(handle).not.toHaveBeenCalled();
  });

  it('keep the newer handler when an older registration is released', () => {
    const session = createSession();
    const first = vi.fn();
    const second = vi.fn();
    const releaseFirst = registerCanvasCommands(session.view, first);
    registerCanvasCommands(session.view, second);
    releaseFirst();
    expect(sendToCanvas(session, { type: 'fit-view' })).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
