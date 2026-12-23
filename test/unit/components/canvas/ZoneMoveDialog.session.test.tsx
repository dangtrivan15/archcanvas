import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { createSession, defaultSession } from '@/session';
import { ZoneMoveDialog } from '@/components/canvas/ZoneMoveDialog';
import type { ZoneDialogRequest } from '@/store/zoneDialogStore';
import { renderInSession } from '../../../helpers/session';

const REQ: ZoneDialogRequest = {
  kind: 'move',
  title: 'Change zone membership?',
  rows: [{ nodeId: 'web', nodeName: 'Web', fromName: 'Public', toName: 'No zone' }],
  confirmLabel: 'Move',
  declineLabel: 'Cancel',
};

describe('ZoneMoveDialog answers in the session in context', () => {
  it('Move settles the provider session request and leaves the default session alone', async () => {
    const a = defaultSession();
    const b = createSession();
    let askedB!: Promise<string>;
    renderInSession(<ZoneMoveDialog />, b);
    act(() => {
      askedB = b.zoneDialog.getState().ask(REQ);
    });
    await act(async () => {});
    expect(a.zoneDialog.getState().pending).toBeNull();

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    });
    await expect(askedB).resolves.toBe('confirm');
    expect(b.zoneDialog.getState().pending).toBeNull();
    expect(a.zoneDialog.getState().pending).toBeNull();
  });

  it('a request pending in the default session is not answered by a click in the provider session', async () => {
    const a = defaultSession();
    const b = createSession();
    renderInSession(<ZoneMoveDialog />, b);
    act(() => {
      void a.zoneDialog.getState().ask(REQ);
      void b.zoneDialog.getState().ask(REQ);
    });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    });
    expect(b.zoneDialog.getState().pending).toBeNull();
    expect(a.zoneDialog.getState().pending).toBe(REQ);
    act(() => a.zoneDialog.getState().dismiss());
  });
});
