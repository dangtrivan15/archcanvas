import { describe, it, expect, onTestFinished } from 'vitest';
import { deepActiveElement, eventOrigin } from '@/guest';
import { isFocusLost } from '@/guest/dom';
import { fromInside, mountEmbedGuest } from '../../helpers/guest';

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

describe('isFocusLost', () => {
  it('embed: on nothing, on <body>, or on the box\'s own shadow host with nothing in the box focused', () => {
    const embed = mountEmbedGuest();
    const field = document.createElement('input');
    embed.app.appendChild(field);
    expect(isFocusLost(null, embed.box)).toBe(true);
    expect(isFocusLost(document.body, embed.box)).toBe(true);
    expect(isFocusLost(embed.host, embed.box)).toBe(true);

    field.focus();
    expect(isFocusLost(field, embed.box)).toBe(false);
    // The host is focused only through the box, which still holds focus.
    expect(isFocusLost(embed.host, embed.box)).toBe(false);
  });

  it('embed: on an element no longer in the page, which WebKit can still report as the shadow root\'s focus', () => {
    const embed = mountEmbedGuest();
    const field = document.createElement('input');
    embed.app.appendChild(field);
    field.remove();
    expect(isFocusLost(field, embed.box)).toBe(true);
  });

  it('embed: focus on the host page stays where it is, a host page\'s own shadow host among it', () => {
    const embed = mountEmbedGuest();
    const button = inPage(document.createElement('button'));
    // A host page's own element with an open shadow root, focused itself, with nothing inside it focused.
    const widget = inPage(document.createElement('div'));
    widget.attachShadow({ mode: 'open' });
    widget.tabIndex = 0;
    widget.focus();
    expect(deepActiveElement()).toBe(widget);
    expect(isFocusLost(button, embed.box)).toBe(false);
    expect(isFocusLost(widget, embed.box)).toBe(false);
  });

  it('website: only on nothing or on <body>', () => {
    const canvas = inPage(document.createElement('div'));
    const field = inPage(document.createElement('input'));
    expect(isFocusLost(null, canvas)).toBe(true);
    expect(isFocusLost(document.body, canvas)).toBe(true);
    expect(isFocusLost(field, canvas)).toBe(false);
  });
});

describe('eventOrigin', () => {
  it('embed: is where a key started inside the shadow root, where the target is the host', () => {
    const embed = mountEmbedGuest();
    const field = document.createElement('input');
    embed.app.appendChild(field);
    const seen = atDocument('keydown', (ev) => ({ origin: eventOrigin(ev), target: ev.target }));
    fromInside(field, new KeyboardEvent('keydown', { key: 'q', bubbles: true, composed: true }));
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
