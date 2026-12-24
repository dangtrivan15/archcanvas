import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { ZoneMoveDialog } from '@/components/canvas/ZoneMoveDialog';
import { zoneRowText, type ZoneDialogAnswer, type ZoneDialogRequest } from '@/store/zoneDialogStore';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const REQ: ZoneDialogRequest = {
  kind: 'move',
  title: 'Change zone membership?',
  rows: [
    { nodeId: 'web', nodeName: 'Web', fromName: 'Public', toName: 'No zone', trustBefore: 'public' },
    { nodeId: 'loose', nodeName: 'Loose', fromName: 'No zone', toName: 'Internal', trustAfter: 'internal' },
  ],
  confirmLabel: 'Move',
  declineLabel: 'Cancel',
};

/** Shows `req` and returns its answer. */
function ask(req = REQ) {
  let answer!: Promise<ZoneDialogAnswer>;
  act(() => {
    answer = session.zoneDialog.getState().ask(req);
  });
  return answer;
}

const rowTexts = () => screen.queryAllByTestId('zone-dialog-row').map((li) => li.textContent);

describe('ZoneMoveDialog', () => {
  beforeEach(() => {
    act(() => session.zoneDialog.getState().dismiss());
  });

  it('renders nothing while no request is pending', () => {
    renderInSession(<ZoneMoveDialog />, session);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it("shows the title, one row per change and the request's labels", () => {
    renderInSession(<ZoneMoveDialog />, session);
    void ask();
    const dialog = screen.getByRole('alertdialog', { name: 'Change zone membership?' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getAllByTestId('zone-dialog-row').map((li) => li.textContent)).toEqual(REQ.rows.map(zoneRowText));
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('a create request names where each new node would go, and says Keep outside still creates', async () => {
    const create: ZoneDialogRequest = {
      kind: 'create',
      title: 'Add 2 new nodes to Private?',
      rows: [
        { nodeId: 'n', nodeName: 'Service', fromName: '', toName: 'Private', trustAfter: 'private' },
        { nodeId: 'm', nodeName: 'Cache', fromName: '', toName: 'Team' },
      ],
      confirmLabel: 'Add to Private',
      declineLabel: 'Keep outside',
    };
    renderInSession(<ZoneMoveDialog />, session);
    const answer = ask(create);
    const dialog = screen.getByRole('alertdialog', { name: 'Add 2 new nodes to Private?' });
    expect(rowTexts()).toEqual(['Service → Private · trust: private', 'Cache → Team']);
    expect(dialog).toHaveTextContent('Keep outside still creates them, at the nearest free spot outside every zone.');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Keep outside' }));
    });
    await expect(answer).resolves.toBe('decline');

    void ask({ ...create, title: 'Add “Service” to Private?', rows: create.rows.slice(0, 1) });
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Keep outside still creates it, at');
    expect(screen.getByRole('button', { name: 'Add to Private' })).toBeInTheDocument();
  });

  it('Move answers confirm; Cancel answers decline', async () => {
    renderInSession(<ZoneMoveDialog />, session);
    const moved = ask();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    });
    await expect(moved).resolves.toBe('confirm');

    const cancelled = ask();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    await expect(cancelled).resolves.toBe('decline');
    expect(session.zoneDialog.getState().pending).toBeNull();
  });

  it('a request asked while the last dialog is still closing gets its own dialog and its own answer', async () => {
    const next: ZoneDialogRequest = { ...REQ, rows: [{ nodeId: 'team', nodeName: 'Team', fromName: 'Internal', toName: 'Public' }] };
    renderInSession(<ZoneMoveDialog />, session);
    const first = ask();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });
    // Still on screen, animating out, when the next drop asks.
    expect(rowTexts()).toEqual(REQ.rows.map(zoneRowText));
    const second = ask(next);
    await expect(first).resolves.toBe('decline');

    let settled: ZoneDialogAnswer | undefined;
    void second.then((a) => (settled = a));
    // Well past the closing animation.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(settled).toBeUndefined();
    expect(rowTexts()).toEqual(next.rows.map(zoneRowText));
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    });
    await expect(second).resolves.toBe('confirm');
  });
});
