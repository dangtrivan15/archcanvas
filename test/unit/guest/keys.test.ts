import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { createGuestKeys, type EscapeRank } from '@/guest/keys';
import { websiteGuest, type Guest } from '@/guest';
import { mountEmbedGuest } from '../../helpers/guest';

function key(type: 'keydown' | 'keyup', key: string): KeyboardEvent {
  return new KeyboardEvent(type, { key, bubbles: true, cancelable: true, composed: true });
}

/** An element of the page to listen on, removed when the test finishes. */
function keyTarget(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  onTestFinished(() => el.remove());
  return el;
}

describe('the key bus', () => {
  it('runs its handlers in the order they were added', () => {
    const el = keyTarget();
    const keys = createGuestKeys(() => el, () => el);
    const seen: string[] = [];
    keys.listen(() => seen.push('a'));
    keys.listen(() => seen.push('b'));
    keys.listen(() => seen.push('c'));
    el.dispatchEvent(key('keydown', 'q'));
    expect(seen).toEqual(['a', 'b', 'c']);
  });

  it('still runs every handler when one releases itself during the key', () => {
    const el = keyTarget();
    const keys = createGuestKeys(() => el, () => el);
    const seen: string[] = [];
    const releaseA = keys.listen(() => {
      seen.push('a');
      releaseA();
    });
    keys.listen(() => seen.push('b'));
    el.dispatchEvent(key('keydown', 'q'));
    el.dispatchEvent(key('keydown', 'q'));
    expect(seen).toEqual(['a', 'b', 'b']);
  });

  it('listens only while something is registered: keydown and keyup on the target, keydown in the capture phase on the root', () => {
    const root = keyTarget();
    const el = document.createElement('div');
    root.appendChild(el);
    const spies = (on: HTMLElement) => ({ add: vi.spyOn(on, 'addEventListener'), remove: vi.spyOn(on, 'removeEventListener') });
    const atRoot = spies(root);
    const atTarget = spies(el);
    const target = vi.fn(() => el);
    const rootOf = vi.fn(() => root);
    const keys = createGuestKeys(target, rootOf);
    expect(target).not.toHaveBeenCalled();
    expect(rootOf).not.toHaveBeenCalled();
    expect(atRoot.add).not.toHaveBeenCalled();
    expect(atTarget.add).not.toHaveBeenCalled();

    const releaseHandler = keys.listen(() => {});
    const releaseLayer = keys.pushEscape('panel', () => true);
    const calls = (spy: typeof atRoot.add) => spy.mock.calls.map(([type, , options]) => `${type} ${options ?? 'bubble'}`);
    expect(calls(atRoot.add)).toEqual(['keydown true']);
    expect(calls(atTarget.add).sort()).toEqual(['keydown bubble', 'keyup bubble']);

    releaseHandler();
    expect(atRoot.remove).not.toHaveBeenCalled();
    expect(atTarget.remove).not.toHaveBeenCalled();
    releaseLayer();
    for (const { add, remove } of [atRoot, atTarget]) expect(remove.mock.calls).toEqual(add.mock.calls);

    // A second release of the same entry is a no-op; a new registration listens again.
    releaseLayer();
    expect(atRoot.remove).toHaveBeenCalledTimes(1);
    expect(atTarget.remove).toHaveBeenCalledTimes(2);
    keys.listen(() => {});
    expect(atRoot.add).toHaveBeenCalledTimes(2);
    expect(atTarget.add).toHaveBeenCalledTimes(4);
  });

  it('offers Escape to the highest rank, drag over menu over panel, and the newest first within a rank', () => {
    const el = keyTarget();
    const keys = createGuestKeys(() => el, () => el);
    const taken: string[] = [];
    const release = new Map<string, () => void>();
    const layer = (name: string, rank: EscapeRank) => {
      const take = () => {
        taken.push(name);
        return true;
      };
      release.set(name, keys.pushEscape(rank, take));
    };
    layer('panel', 'panel');
    layer('old drag', 'drag');
    layer('old menu', 'menu');
    layer('new drag', 'drag');
    layer('new menu', 'menu');
    for (const top of ['new drag', 'old drag', 'new menu', 'old menu', 'panel']) {
      el.dispatchEvent(key('keydown', 'Escape'));
      release.get(top)!();
    }
    expect(taken).toEqual(['new drag', 'old drag', 'new menu', 'old menu', 'panel']);
  });

  it('offers Escape to the top layer only: a decline lets the handlers run, a take skips them and marks the key handled', () => {
    const el = keyTarget();
    const keys = createGuestKeys(() => el, () => el);
    const below = vi.fn(() => true);
    const top = vi.fn(() => false);
    const handler = vi.fn();
    keys.pushEscape('panel', below);
    keys.pushEscape('menu', top);
    keys.listen(handler);

    const declined = key('keydown', 'Escape');
    el.dispatchEvent(declined);
    expect(top).toHaveBeenCalledTimes(1);
    expect(below).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(declined.defaultPrevented).toBe(false);

    top.mockReturnValue(true);
    const taken = key('keydown', 'Escape');
    el.dispatchEvent(taken);
    expect(top).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(taken.defaultPrevented).toBe(true);

    // Any other key goes to the handlers.
    el.dispatchEvent(key('keydown', 'q'));
    expect(top).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('offers a menu or a drag Escape before the focused element hears it, and the Key after', () => {
    const root = keyTarget();
    const focused = document.createElement('button');
    root.appendChild(focused);
    const keys = createGuestKeys(() => root, () => root);
    const order: string[] = [];
    focused.addEventListener('keydown', () => order.push('focused'));
    for (const rank of ['menu', 'drag'] as const) {
      const release = keys.pushEscape(rank, () => {
        order.push(rank);
        return true;
      });
      const e = key('keydown', 'Escape');
      focused.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
      release();
    }
    keys.pushEscape('panel', () => {
      order.push('panel');
      return true;
    });
    focused.dispatchEvent(key('keydown', 'Escape'));
    expect(order).toEqual(['menu', 'drag', 'focused', 'panel']);
  });

  it('offers no layer an Escape that a Radix layer already handled', () => {
    const el = keyTarget();
    const radix = (e: KeyboardEvent) => e.preventDefault();
    document.addEventListener('keydown', radix, true);
    onTestFinished(() => document.removeEventListener('keydown', radix, true));
    const keys = createGuestKeys(() => el, () => el);
    const take = vi.fn(() => true);
    const handler = vi.fn();
    keys.pushEscape('drag', take);
    keys.listen(handler);
    el.dispatchEvent(key('keydown', 'Escape'));
    expect(take).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('offers the Key no Escape that the focused element already handled', () => {
    const el = keyTarget();
    const field = document.createElement('button');
    el.appendChild(field);
    field.addEventListener('keydown', (e) => e.preventDefault());
    const keys = createGuestKeys(() => el, () => el);
    const take = vi.fn(() => true);
    const handler = vi.fn();
    keys.pushEscape('panel', take);
    keys.listen(handler);
    field.dispatchEvent(key('keydown', 'Escape'));
    expect(take).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('keys going out', () => {
  it('embed: the host page hears an unhandled key, but not a handled one or one typed in a field of the box', () => {
    const embed = mountEmbedGuest();
    const button = document.createElement('button');
    const field = document.createElement('input');
    const select = document.createElement('select');
    embed.app.append(button, field, select);
    onTestFinished(embed.guest.keys.listen((e) => {
      if (e.key === 'h') e.preventDefault();
    }));
    const heard: string[] = [];
    const onHost = (e: KeyboardEvent) => heard.push(`${e.type} ${e.key}`);
    document.addEventListener('keydown', onHost);
    document.addEventListener('keyup', onHost);
    onTestFinished(() => {
      document.removeEventListener('keydown', onHost);
      document.removeEventListener('keyup', onHost);
    });

    button.focus();
    button.dispatchEvent(key('keydown', 'q'));
    button.dispatchEvent(key('keyup', 'q'));
    button.dispatchEvent(key('keydown', 'h'));
    field.focus();
    field.dispatchEvent(key('keydown', 'x'));
    field.dispatchEvent(key('keyup', 'x'));
    select.focus();
    select.dispatchEvent(key('keydown', 'ArrowDown'));
    select.dispatchEvent(key('keyup', 'ArrowDown'));

    expect(heard).toEqual(['keydown q', 'keyup q']);
  });

  it('website: a window listener added after the bus still hears a handled key and a key typed in a field', () => {
    const guest = websiteGuest();
    expect(websiteGuest()).toBe(guest);
    onTestFinished(guest.keys.listen((e) => {
      if (e.key === 'h') e.preventDefault();
    }));
    const later = vi.fn<(e: KeyboardEvent) => void>();
    window.addEventListener('keydown', later);
    window.addEventListener('keyup', later);
    onTestFinished(() => {
      window.removeEventListener('keydown', later);
      window.removeEventListener('keyup', later);
    });
    const field = document.createElement('input');
    document.body.appendChild(field);
    onTestFinished(() => field.remove());

    document.body.dispatchEvent(key('keydown', 'h'));
    field.focus();
    field.dispatchEvent(key('keydown', 'x'));
    field.dispatchEvent(key('keyup', 'x'));

    expect(later.mock.calls.map(([e]) => `${e.type} ${e.key} ${e.defaultPrevented}`)).toEqual([
      'keydown h true',
      'keydown x false',
      'keyup x false',
    ]);
  });
});

describe("each guest's capture pass", () => {
  // Radix hears Escape in the capture phase on its layer's root node: the box's shadow root, or the website's document.
  it.each(['embed', 'website'])("%s: runs after Radix's capture listener and before the focused element", (name) => {
    const button = document.createElement('button');
    let guest: Guest;
    let radixRoot: Document | ShadowRoot = document;
    if (name === 'embed') {
      const embed = mountEmbedGuest();
      embed.app.appendChild(button);
      guest = embed.guest;
      radixRoot = embed.root;
    } else {
      document.body.appendChild(button);
      onTestFinished(() => button.remove());
      guest = websiteGuest();
    }
    const order: string[] = [];
    const radix = () => order.push('radix');
    radixRoot.addEventListener('keydown', radix, true);
    onTestFinished(() => radixRoot.removeEventListener('keydown', radix, true));
    button.addEventListener('keydown', () => order.push('focused'));
    onTestFinished(guest.keys.pushEscape('menu', () => {
      order.push('menu');
      return true;
    }));
    button.dispatchEvent(key('keydown', 'Escape'));
    expect(order).toEqual(['radix', 'menu']);
  });
});
