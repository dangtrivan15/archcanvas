import { describe, expect, it, vi, afterEach } from 'vitest';
import { act, cleanup } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { ReactNode } from 'react';

// The canvas's wheel props are read off the props the real Canvas hands ReactFlow: the cheapest faithful observation.
// Everything else of @xyflow/react stays real, so the canvas's own hooks run as they do in the app.
const flowProps = vi.hoisted(() => ({ last: undefined as Record<string, unknown> | undefined }));
vi.mock('@xyflow/react', async (importActual) => ({
  ...(await importActual<typeof import('@xyflow/react')>()),
  ReactFlow: (props: Record<string, unknown> & { children?: ReactNode }) => {
    flowProps.last = props;
    return null;
  },
}));

import { Canvas } from '@/components/canvas/Canvas';
import { websiteGuest } from '@/guest';
import { createTestSession, renderInSession } from '../../helpers/session';
import { fromInside, mountEmbedGuest, renderInGuest } from '../../helpers/guest';

afterEach(cleanup);

/** Counts how often `subscribeActive` calls back. */
function watch(guest: { subscribeActive(cb: () => void): () => void }) {
  const cb = vi.fn();
  guest.subscribeActive(cb);
  return cb;
}

const pointerdown = (el: Element) => el.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true, cancelable: true }));

describe('active: whether the canvas takes the wheel', () => {
  it('website: always active, and never calls back', () => {
    const guest = websiteGuest();
    const cb = watch(guest);
    expect(guest.active()).toBe(true);
    pointerdown(document.body);
    expect(guest.active()).toBe(true);
    expect(cb).not.toHaveBeenCalled();
    guest.dispose();
    expect(guest.active()).toBe(true);
  });

  it('embed: starts inactive; a press inside activates once, one on the host page deactivates', () => {
    const embed = mountEmbedGuest();
    const cb = watch(embed.guest);
    expect(embed.guest.active()).toBe(false);

    const press = new Event('pointerdown', { bubbles: true, composed: true, cancelable: true });
    embed.app.dispatchEvent(press);
    // The activating press still does what it would have done.
    expect(press.defaultPrevented).toBe(false);
    expect(embed.guest.active()).toBe(true);
    expect(cb).toHaveBeenCalledTimes(1);

    pointerdown(embed.app);
    expect(embed.guest.active()).toBe(true);
    expect(cb).toHaveBeenCalledTimes(1);

    const outside = document.createElement('div');
    document.body.appendChild(outside);
    pointerdown(outside);
    outside.remove();
    expect(embed.guest.active()).toBe(false);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('embed: a press the host sees retargeted to the host, from inside the box, still counts as inside', () => {
    const embed = mountEmbedGuest();
    const inner = document.createElement('span');
    embed.app.appendChild(inner);
    pointerdown(embed.app);
    expect(embed.guest.active()).toBe(true);

    fromInside(inner, 'pointerdown');
    expect(embed.guest.active()).toBe(true);

    // The same retargeted press from a node outside the box is outside.
    const outside = document.createElement('div');
    embed.root.appendChild(outside);
    fromInside(outside, 'pointerdown');
    expect(embed.guest.active()).toBe(false);
  });

  it('embed: focus leaving to the host page deactivates; to nothing, or within the box, does not', () => {
    const embed = mountEmbedGuest();
    const hostInput = document.createElement('input');
    document.body.appendChild(hostInput);
    const inside = document.createElement('input');
    embed.app.appendChild(inside);
    const focusOut = (relatedTarget: EventTarget | null) =>
      embed.app.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget }));

    pointerdown(embed.app);
    focusOut(null);
    expect(embed.guest.active()).toBe(true);
    focusOut(inside);
    expect(embed.guest.active()).toBe(true);
    focusOut(hostInput);
    expect(embed.guest.active()).toBe(false);
    hostInput.remove();
  });

  it('embed: the box is a focus container out of the tab order; the website\'s root is left as it is', () => {
    const embed = mountEmbedGuest();
    expect(embed.box.getAttribute('tabindex')).toBe('-1');
    act(() => embed.box.focus());
    expect(embed.root.activeElement).toBe(embed.box);
    websiteGuest();
    expect(document.documentElement.hasAttribute('tabindex')).toBe(false);
  });

  it('embed: after dispose, nothing changes and the document listener is gone', () => {
    const embed = mountEmbedGuest();
    pointerdown(embed.app);
    expect(embed.guest.active()).toBe(true);
    const remove = vi.spyOn(document, 'removeEventListener');
    embed.guest.dispose();
    expect(remove).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    remove.mockRestore();

    pointerdown(document.body);
    expect(embed.guest.active()).toBe(true);

    const second = mountEmbedGuest();
    const cb = watch(second.guest);
    second.guest.dispose();
    pointerdown(second.app);
    expect(second.guest.active()).toBe(false);
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('a pinch over an inactive box', () => {
  const wheel = (el: Element, ctrlKey: boolean) => {
    const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, ctrlKey });
    // happy-dom's WheelEvent drops the modifier flags from its init.
    Object.defineProperty(e, 'ctrlKey', { value: ctrlKey });
    el.dispatchEvent(e);
    return e;
  };

  it('never reaches the canvas, and is not prevented, so the host page zooms', () => {
    const embed = mountEmbedGuest();
    const inner = vi.fn();
    embed.app.addEventListener('wheel', inner);
    const e = wheel(embed.app, true);
    expect(inner).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });

  it('a plain wheel still reaches the canvas and the host page', () => {
    const embed = mountEmbedGuest();
    const inner = vi.fn();
    const page = vi.fn();
    embed.app.addEventListener('wheel', inner);
    document.addEventListener('wheel', page);
    wheel(embed.app, false);
    document.removeEventListener('wheel', page);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('active: a pinch reaches the canvas', () => {
    const embed = mountEmbedGuest();
    const inner = vi.fn();
    embed.app.addEventListener('wheel', inner);
    pointerdown(embed.app);
    wheel(embed.app, true);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it('after dispose, a pinch reaches the canvas', () => {
    const embed = mountEmbedGuest();
    const inner = vi.fn();
    embed.app.addEventListener('wheel', inner);
    embed.guest.dispose();
    wheel(embed.app, true);
    expect(inner).toHaveBeenCalledTimes(1);
  });
});

describe('the canvas takes the wheel when the guest is active', () => {
  const wheel = () => {
    const p = flowProps.last!;
    return { panOnScroll: p.panOnScroll, zoomOnPinch: p.zoomOnPinch, preventScrolling: p.preventScrolling, zoomOnScroll: p.zoomOnScroll };
  };

  it('website: the wheel props are true, as ever', () => {
    flowProps.last = undefined;
    renderInSession(<ReactFlowProvider><Canvas /></ReactFlowProvider>, createTestSession());
    expect(wheel()).toEqual({ panOnScroll: true, zoomOnPinch: true, preventScrolling: true, zoomOnScroll: false });
  });

  it('embed: false until a press in the box, then true', () => {
    flowProps.last = undefined;
    const embed = mountEmbedGuest();
    renderInGuest(<ReactFlowProvider><Canvas /></ReactFlowProvider>, { session: createTestSession(), guest: embed });
    expect(wheel()).toEqual({ panOnScroll: false, zoomOnPinch: false, preventScrolling: false, zoomOnScroll: false });
    act(() => void pointerdown(embed.app));
    expect(wheel()).toEqual({ panOnScroll: true, zoomOnPinch: true, preventScrolling: true, zoomOnScroll: false });
    act(() => void pointerdown(document.body));
    expect(wheel().panOnScroll).toBe(false);
  });
});
