import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { Session } from '@/session';
import { createEmbedGuest, websiteGuest } from '@/guest';
import { createTestSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

/**
 * Escape at the box's edge. A host's Radix dialog hears Escape on `document` in the capture phase, before anything in
 * the box can stop it. So the embed guest hears it first, on `window` in the capture phase, stops it there and types
 * it again inside the box alone. The host's listener below stands for that dialog.
 */

let session: Session;
/** Every Escape a host listener on `document`, in the capture phase, heard. */
let heard: KeyboardEvent[];
const onHostKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') heard.push(e);
};

beforeEach(() => {
  session = createTestSession();
  heard = [];
  document.addEventListener('keydown', onHostKey, true);
});
afterEach(() => {
  cleanup();
  document.removeEventListener('keydown', onHostKey, true);
});

/** Presses Escape at `el` as a browser does: at the focused element, through each shadow root out to the window. */
function escapeAt(el: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true, ...init });
  act(() => void el.dispatchEvent(e));
  return e;
}

/** An embed guest, disposed when the test ends, with a button in its app. */
function mountBox() {
  const embed = mountEmbedGuest();
  onTestFinished(() => embed.guest.dispose());
  const button = document.createElement('button');
  embed.app.appendChild(button);
  return { embed, button };
}

/** A button of the host page's own, outside the box. */
function hostButton(): HTMLButtonElement {
  const button = document.body.appendChild(document.createElement('button'));
  onTestFinished(() => button.remove());
  return button;
}

/** Waits for `selector` to be drawn in `scope`. */
async function drawn(scope: ParentNode, selector: string): Promise<HTMLElement> {
  await waitFor(() => expect(scope.querySelector(selector)).not.toBeNull());
  return scope.querySelector<HTMLElement>(selector)!;
}

describe('an Escape from inside the box', () => {
  it("(a) never reaches the host's listener, and the guest's Escape layer takes it once", () => {
    const { embed, button } = mountBox();
    const take = vi.fn(() => true);
    onTestFinished(embed.guest.keys.pushEscape('menu', take));

    escapeAt(button);
    expect(heard).toEqual([]);
    expect(take).toHaveBeenCalledTimes(1);
  });

  it("(b) closes a Radix Dialog drawn in the box's pop-ups, and leaves a Dialog in the host's document open", async () => {
    const embed = mountEmbedGuest();
    onTestFinished(() => embed.guest.dispose());
    const hostChange = vi.fn();
    render(
      <RadixDialog.Root open onOpenChange={hostChange}>
        <RadixDialog.Portal>
          <RadixDialog.Content data-testid="host-dialog">
            <RadixDialog.Title>Host</RadixDialog.Title>
            <RadixDialog.Description>The host page&apos;s own dialog</RadixDialog.Description>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>,
    );
    await drawn(document.body, '[data-testid="host-dialog"]');
    const boxChange = vi.fn();
    renderInGuest(
      <Dialog defaultOpen onOpenChange={boxChange}>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>Pick a name</DialogDescription>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>,
      { session, guest: embed },
    );
    const content = await drawn(embed.popups, '[data-testid="dialog-content"]');

    escapeAt(within(content).getByLabelText('Name'));
    expect(boxChange).toHaveBeenCalledWith(false);
    expect(hostChange).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
  });

  it('(d) prevents the original one the box took, and carries a held key and a composition into the box', () => {
    const { embed, button } = mountBox();
    const seen: KeyboardEvent[] = [];
    onTestFinished(
      embed.guest.keys.pushEscape('menu', (e) => {
        seen.push(e);
        return true;
      }),
    );

    const original = escapeAt(button, { shiftKey: true, repeat: true, isComposing: true });
    expect(original.defaultPrevented).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(original);
    const { key, code, shiftKey, ctrlKey, repeat, isComposing, composed } = seen[0];
    expect({ key, code, shiftKey, ctrlKey, repeat, isComposing, composed }).toEqual({
      key: 'Escape',
      code: 'Escape',
      shiftKey: true,
      ctrlKey: false,
      repeat: true,
      isComposing: true,
      composed: false,
    });
    expect(heard).toEqual([]);
  });

  it("(d) control: one the box leaves alone is prevented too, so a host's native dialog or popover around the box stays open", () => {
    const { button } = mountBox();
    const original = escapeAt(button);
    expect(original.defaultPrevented).toBe(true);
    expect(heard).toEqual([]);
  });

  it('(e) reaches the host once the guest is disposed', () => {
    const { embed, button } = mountBox();
    escapeAt(button);
    expect(heard).toEqual([]);

    embed.guest.dispose();
    escapeAt(button);
    expect(heard).toHaveLength(1);
  });

  it('(g) closes only the topmost of a box menu opened over a box dialog, then the dialog, and the host hears neither', async () => {
    const embed = mountEmbedGuest();
    onTestFinished(() => embed.guest.dispose());
    const dialogChange = vi.fn();
    renderInGuest(
      <Dialog defaultOpen onOpenChange={dialogChange}>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>Pick a name</DialogDescription>
          <DropdownMenu>
            <DropdownMenuTrigger>menu</DropdownMenuTrigger>
            <DropdownMenuContent data-testid="dropdown-content"><DropdownMenuItem>one</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </DialogContent>
      </Dialog>,
      { session, guest: embed },
    );
    const dialog = await drawn(embed.popups, '[data-testid="dialog-content"]');
    fireEvent.keyDown(within(dialog).getByText('menu'), { key: 'Enter' });
    const menu = await drawn(embed.popups, '[data-testid="dropdown-content"]');
    await waitFor(() => expect(menu.contains(embed.root.activeElement)).toBe(true));

    escapeAt(embed.root.activeElement!);
    await waitFor(() => expect(embed.popups.querySelector('[data-testid="dropdown-content"]')).toBeNull());
    expect(dialogChange).not.toHaveBeenCalled();

    escapeAt(dialog);
    expect(dialogChange).toHaveBeenCalledWith(false);
    expect(heard).toEqual([]);
  });

  it('(h) never reaches a host listener on window, in the capture phase, added after the guest', () => {
    const { button } = mountBox();
    const late = vi.fn();
    window.addEventListener('keydown', late, true);
    onTestFinished(() => window.removeEventListener('keydown', late, true));

    escapeAt(button);
    expect(late).not.toHaveBeenCalled();
  });
});

describe('an Escape that is not composed', () => {
  it('(i) is left alone where it reaches window: a box in light DOM would hear its own copy there, again and again', () => {
    // The box in the page's light DOM, not behind a shadow root: an Escape that isn't composed climbs to window from it.
    const box = document.body.appendChild(document.createElement('div'));
    onTestFinished(() => box.remove());
    const app = box.appendChild(document.createElement('div'));
    const popups = box.appendChild(document.createElement('div'));
    const guest = createEmbedGuest({ box, app, popups, openExternal: () => {} });
    onTestFinished(() => guest.dispose());
    const button = app.appendChild(document.createElement('button'));

    const original = escapeAt(button, { composed: false });
    expect(heard).toEqual([original]);
    expect(original.defaultPrevented).toBe(false);
  });
});

describe('an Escape outside the box', () => {
  it("(c) typed in the host's document reaches the host's listener, and the box's Escape layer isn't offered it", () => {
    const { embed } = mountBox();
    const take = vi.fn(() => true);
    onTestFinished(embed.guest.keys.pushEscape('menu', take));

    const original = escapeAt(hostButton());
    expect(heard).toHaveLength(1);
    expect(heard[0]).toBe(original);
    expect(take).not.toHaveBeenCalled();
  });

  it('(f) website guest: the host listener hears it, and the Escape layer still takes it', () => {
    const take = vi.fn(() => true);
    onTestFinished(websiteGuest().keys.pushEscape('menu', take));

    const original = escapeAt(hostButton());
    expect(heard).toHaveLength(1);
    expect(heard[0]).toBe(original);
    expect(take).toHaveBeenCalledTimes(1);
  });
});
