import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ZoneMoveDialog } from '@/components/canvas/ZoneMoveDialog';
import { useZoneDialogStore, zoneRowText, type ZoneDialogAnswer, type ZoneDialogRequest } from '@/store/zoneDialogStore';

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

/** Shows REQ and returns its answer. */
function ask() {
  let answer!: Promise<ZoneDialogAnswer>;
  act(() => {
    answer = useZoneDialogStore.getState().ask(REQ);
  });
  return answer;
}

describe('ZoneMoveDialog', () => {
  beforeEach(() => {
    act(() => useZoneDialogStore.getState().dismiss());
  });

  it('renders nothing while no request is pending', () => {
    render(<ZoneMoveDialog />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it("shows the title, one row per change and the request's labels", () => {
    render(<ZoneMoveDialog />);
    void ask();
    const dialog = screen.getByRole('alertdialog', { name: 'Change zone membership?' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getAllByTestId('zone-dialog-row').map((li) => li.textContent)).toEqual(REQ.rows.map(zoneRowText));
    expect(screen.getByRole('button', { name: 'Move' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('Move answers confirm; Cancel answers decline', async () => {
    render(<ZoneMoveDialog />);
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
    expect(useZoneDialogStore.getState().pending).toBeNull();
  });
});
