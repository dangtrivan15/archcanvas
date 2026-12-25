import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

afterEach(cleanup);

const GUARD = '[data-radix-focus-guard]';
const guardsIn = (root: ParentNode) => [...root.querySelectorAll(GUARD)];
const bodyChildren = () => [...document.body.children];

function dialogs(open: boolean, second = false): ReactElement {
  return (
    <>
      <button data-testid="opener">open</button>
      <Dialog open={open}>
        <DialogContent>
          <DialogTitle>One</DialogTitle>
          <DialogDescription>First</DialogDescription>
          {second && (
            <Dialog open>
              <DialogContent>
                <DialogTitle>Two</DialogTitle>
                <DialogDescription>Second</DialogDescription>
              </DialogContent>
            </Dialog>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

describe('Radix focus guards go in the tree their pop-up lives in', () => {
  it('website: with focus in the page, the guards are the first and last children of body, and go on close', async () => {
    const session = createTestSession();
    const view = renderInSession(dialogs(false), session);
    const opener = document.querySelector<HTMLElement>('[data-testid="opener"]')!;
    act(() => opener.focus());
    expect(guardsIn(document)).toHaveLength(0);

    view.rerender(dialogs(true));
    expect(guardsIn(document)).toHaveLength(2);
    expect(document.body.firstElementChild?.matches(GUARD)).toBe(true);
    expect(document.body.lastElementChild?.matches(GUARD)).toBe(true);

    view.rerender(dialogs(false));
    await waitFor(() => expect(guardsIn(document)).toHaveLength(0));
  });

  it('embed: with focus in the box, the guards are in its shadow root, and the page gains nothing', async () => {
    const embed = mountEmbedGuest();
    const view = renderInGuest(dialogs(false), { session: createTestSession(), guest: embed });
    const opener = embed.app.querySelector<HTMLElement>('[data-testid="opener"]')!;
    act(() => opener.focus());
    expect(embed.root.activeElement).toBe(opener);
    const before = bodyChildren();

    view.rerender(dialogs(true));
    expect(guardsIn(embed.root)).toHaveLength(2);
    expect(embed.root.firstElementChild?.matches(GUARD)).toBe(true);
    expect(embed.root.lastElementChild?.matches(GUARD)).toBe(true);
    expect(guardsIn(document)).toHaveLength(0);
    expect(bodyChildren()).toEqual(before);

    view.rerender(dialogs(false));
    await waitFor(() => expect(guardsIn(embed.root)).toHaveLength(0));
    expect(guardsIn(document)).toHaveLength(0);
    expect(bodyChildren()).toEqual(before);
  });

  // A pop-up opened by a pointer often finds nothing focused: a menubar trigger keeps focus where it was, WebKit never
  // focuses a clicked button, and a menu item that opens a dialog is gone by then. The guards follow the pop-up.
  it.each<[string, ReactElement]>([
    [
      'a dialog',
      <Dialog open>
        <DialogContent>
          <DialogTitle>One</DialogTitle>
          <DialogDescription>First</DialogDescription>
        </DialogContent>
      </Dialog>,
    ],
    [
      'a menu',
      <DropdownMenu open>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    ],
    [
      'a popover',
      <Popover open>
        <PopoverTrigger>Pop</PopoverTrigger>
        <PopoverContent>Popped</PopoverContent>
      </Popover>,
    ],
  ])('embed: with nothing focused, %s puts its guards in the shadow root, and the page gains nothing', async (_, ui) => {
    const embed = mountEmbedGuest();
    expect(document.activeElement).toBe(document.body);
    const before = bodyChildren();

    const view = renderInGuest(ui, { session: createTestSession(), guest: embed });
    await waitFor(() => expect(guardsIn(embed.root)).toHaveLength(2));
    expect(embed.root.firstElementChild?.matches(GUARD)).toBe(true);
    expect(embed.root.lastElementChild?.matches(GUARD)).toBe(true);
    expect(guardsIn(document)).toHaveLength(0);
    expect(bodyChildren()).toEqual(before);

    view.unmount();
    expect(guardsIn(embed.root)).toHaveLength(0);
    expect(bodyChildren()).toEqual(before);
  });

  it('website: with nothing focused, a dialog still puts its guards at the edges of body', () => {
    expect(document.activeElement).toBe(document.body);
    renderInSession(dialogs(true), createTestSession());
    expect(guardsIn(document)).toHaveLength(2);
    expect(document.body.firstElementChild?.matches(GUARD)).toBe(true);
    expect(document.body.lastElementChild?.matches(GUARD)).toBe(true);
  });

  it('embed: two nested dialogs share one pair, which goes when the last one closes', async () => {
    const embed = mountEmbedGuest();
    const view = renderInGuest(dialogs(false), { session: createTestSession(), guest: embed });
    act(() => embed.app.querySelector<HTMLElement>('[data-testid="opener"]')!.focus());

    view.rerender(dialogs(true));
    expect(guardsIn(embed.root)).toHaveLength(2);
    view.rerender(dialogs(true, true));
    expect(guardsIn(embed.root)).toHaveLength(2);
    view.rerender(dialogs(true, false));
    expect(guardsIn(embed.root)).toHaveLength(2);
    view.rerender(dialogs(false));
    await waitFor(() => expect(guardsIn(embed.root)).toHaveLength(0));
    expect(guardsIn(document)).toHaveLength(0);
  });

  it('embed: guards removed by the host page are placed again when another dialog opens', () => {
    const embed = mountEmbedGuest();
    const view = renderInGuest(dialogs(false), { session: createTestSession(), guest: embed });
    act(() => embed.app.querySelector<HTMLElement>('[data-testid="opener"]')!.focus());
    view.rerender(dialogs(true));
    expect(guardsIn(embed.root)).toHaveLength(2);

    // What a host page's own Radix does when its last dialog closes.
    guardsIn(embed.root).forEach((g) => g.remove());
    expect(guardsIn(embed.root)).toHaveLength(0);

    expect(() => view.rerender(dialogs(true, true))).not.toThrow();
    expect(guardsIn(embed.root)).toHaveLength(2);
    expect(embed.root.firstElementChild?.matches(GUARD)).toBe(true);
  });
});
