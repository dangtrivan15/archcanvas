import { describe, it, expect, afterEach } from 'vitest';
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

afterEach(cleanup);

/** A button that opens a Dialog with two fields. Its last tabbable is the Dialog's own Close button. */
function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button data-testid="opener" onClick={() => setOpen(true)}>open</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>Pick a name</DialogDescription>
          <input data-testid="first" aria-label="First" />
          <input data-testid="second" aria-label="Second" />
        </DialogContent>
      </Dialog>
    </>
  );
}

const find = (scope: ParentNode, id: string) => scope.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const closeButton = (scope: ParentNode) => [...scope.querySelectorAll('button')].find((b) => b.textContent === 'Close') as HTMLElement;

/**
 * Focus is on a button inside the guest's tree, the case that broke unpatched: from outside the shadow root, the active
 * element is the host, so FocusScope took the focus to be outside the trap.
 */
async function openFromFocusedButton(app: ParentNode, popups: ParentNode, active: () => Element | null) {
  const opener = find(app, 'opener');
  act(() => opener.focus());
  expect(active()).toBe(opener);
  fireEvent.click(opener);
  await waitFor(() => expect(find(popups, 'first')).not.toBeNull());
}

describe('Radix focus works through the guest', () => {
  it('embed: an opened Dialog focuses its first field, and Tab wraps both ways', async () => {
    const guest = mountEmbedGuest();
    renderInGuest(<Harness />, { session: createTestSession(), guest });
    const active = () => guest.root.activeElement;
    await openFromFocusedButton(guest.app, guest.popups, active);

    const first = find(guest.popups, 'first');
    const close = closeButton(guest.popups);
    await waitFor(() => expect(active()).toBe(first));

    act(() => close.focus());
    fireEvent.keyDown(close, { key: 'Tab' });
    expect(active()).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(active()).toBe(close);
  });

  it('website guest (control): the same in the document', async () => {
    const r = renderInSession(<Harness />, createTestSession());
    const active = () => document.activeElement;
    await openFromFocusedButton(r.container, document.body, active);

    const first = find(document.body, 'first');
    const close = closeButton(document.body);
    await waitFor(() => expect(active()).toBe(first));

    act(() => close.focus());
    fireEvent.keyDown(close, { key: 'Tab' });
    expect(active()).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(active()).toBe(close);
  });
});
