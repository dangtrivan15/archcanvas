import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, waitFor } from '@testing-library/react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

afterEach(cleanup);

const ITEMS = ['Toggle Left Panel', 'Toggle Right Panel', 'Toggle Status Bar', 'Focus Mode', 'Appearance…'];

function Menu() {
  return (
    <DropdownMenu open>
      <DropdownMenuTrigger>View</DropdownMenuTrigger>
      <DropdownMenuContent>
        {ITEMS.map((label) => (
          <DropdownMenuItem key={label}>{label}</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Walks an open menu by keyboard: ArrowDown from the content, ArrowDown again, then T. Radix finds "where focus is" by
 * `document.activeElement`, which in a shadow root is the shadow host: unpatched, each move tried every item in turn
 * and stopped on the last, and typeahead started over from the top.
 */
async function walk(scope: ParentNode, active: () => Element | null) {
  const content = scope.querySelector<HTMLElement>('[role="menu"]')!;
  const item = (label: string) => [...scope.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === label);
  await waitFor(() => expect(active()).toBe(content));

  fireEvent.keyDown(content, { key: 'ArrowDown' });
  await waitFor(() => expect(active()).toBe(item('Toggle Left Panel')));
  fireEvent.keyDown(active()!, { key: 'ArrowDown' });
  await waitFor(() => expect(active()).toBe(item('Toggle Right Panel')));
  // The next item from the focused one that starts with the letter, not the first in the menu.
  fireEvent.keyDown(active()!, { key: 't' });
  await waitFor(() => expect(active()).toBe(item('Toggle Status Bar')));
}

describe('a Radix menu moves focus by keyboard through a shadow root', () => {
  it('embed: arrows move one item at a time, and a letter goes to the next item it starts', async () => {
    const embed = mountEmbedGuest();
    renderInGuest(<Menu />, { session: createTestSession(), guest: embed });
    await walk(embed.popups, () => embed.root.activeElement);
  });

  it('website (control): the same in the document', async () => {
    renderInSession(<Menu />, createTestSession());
    await walk(document.body, () => document.activeElement);
  });

  it('control: in the embed, the page sees the shadow host as focused, as a browser does', async () => {
    const embed = mountEmbedGuest();
    renderInGuest(<Menu />, { session: createTestSession(), guest: embed });
    await waitFor(() => expect(embed.root.activeElement?.getAttribute('role')).toBe('menu'));
    expect(document.activeElement).toBe(embed.host);
  });
});
