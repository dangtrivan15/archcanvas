import { describe, it, expect, onTestFinished } from 'vitest';
import { deepActiveElement, eventOrigin } from '@/guest';
import { mountEmbedGuest } from '../../helpers/guest';

function inPage<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el);
  onTestFinished(() => el.remove());
  return el;
}

/** Reads `read(e)` from the next `type` event `document` hears. */
function atDocument<T>(type: string, read: (e: Event) => T): { value: T | undefined } {
  const seen: { value: T | undefined } = { value: undefined };
  const listener = (e: Event) => {
    seen.value = read(e);
  };
  document.addEventListener(type, listener);
  onTestFinished(() => document.removeEventListener(type, listener));
  return seen;
}

describe('deepActiveElement', () => {
  it('embed: is the field focused inside an open shadow root, where document.activeElement is the host', () => {
    const embed = mountEmbedGuest();
    const field = document.createElement('input');
    embed.app.appendChild(field);
    field.focus();
    expect(document.activeElement).toBe(embed.host);
    expect(deepActiveElement()).toBe(field);
  });

  it('website: is document.activeElement', () => {
    const field = inPage(document.createElement('input'));
    field.focus();
    expect(deepActiveElement()).toBe(field);
    field.blur();
    expect(deepActiveElement()).toBe(document.activeElement);
    expect(deepActiveElement()).toBe(document.body);
  });
});

describe('eventOrigin', () => {
  it('embed: is where a key started inside the shadow root, where the target is the host', () => {
    const embed = mountEmbedGuest();
    const field = document.createElement('input');
    embed.app.appendChild(field);
    // happy-dom doesn't retarget: the event is dispatched at the host, as a browser shows it to a page listener,
    // and carries the path a browser gives it, which starts at the field.
    const e = new KeyboardEvent('keydown', { key: 'q', bubbles: true, composed: true });
    const path = [field, embed.app, embed.box, embed.root, embed.host, document.body, document.documentElement, document, window];
    Object.defineProperty(e, 'composedPath', { value: () => path });
    const seen = atDocument('keydown', (ev) => ({ origin: eventOrigin(ev), target: ev.target }));
    embed.host.dispatchEvent(e);
    expect(seen.value?.origin).toBe(field);
    expect(seen.value?.target).toBe(embed.host);
  });

  it('website: is the target', () => {
    const field = inPage(document.createElement('input'));
    const seen = atDocument('keydown', (ev) => ({ origin: eventOrigin(ev), target: ev.target }));
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, composed: true }));
    expect(seen.value?.origin).toBe(field);
    expect(seen.value?.target).toBe(field);
  });

  it('is the target when the path starts at no element', () => {
    const seen: { origin?: EventTarget | null; target?: EventTarget | null } = {};
    const listener = (e: Event) => {
      seen.origin = eventOrigin(e);
      seen.target = e.target;
    };
    window.addEventListener('keydown', listener);
    onTestFinished(() => window.removeEventListener('keydown', listener));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q' }));
    expect(seen.target).toBeTruthy();
    expect(seen.target).not.toBeInstanceOf(Element);
    expect(seen.origin).toBe(seen.target);
  });
});
