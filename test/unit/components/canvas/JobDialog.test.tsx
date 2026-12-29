import { describe, it, expect, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { JobDialog } from '@/components/canvas/JobDialog';
import type { JobDialogAnswer, JobDialogRequest } from '@/store/jobDialogStore';
import { createTestSession, renderInSession } from '../../../helpers/session';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

const REQ: JobDialogRequest = {
  kind: 'move',
  title: 'Move the job?',
  nameLabel: 'Job name',
  proposed: 'cache',
  taken: ['database'],
  notes: ['2 arrows between job a and b will be removed.', 'Another note.'],
  confirmLabel: 'Move',
};

function ask(req = REQ) {
  let answer!: Promise<JobDialogAnswer>;
  act(() => {
    answer = session.jobDialog.getState().ask(req);
  });
  return answer;
}

const input = () => screen.getByLabelText('Job name') as HTMLInputElement;
const confirm = () => screen.getByRole('button', { name: 'Move' }) as HTMLButtonElement;

describe('JobDialog', () => {
  it('lists the notes and prefills the name', () => {
    renderInSession(<JobDialog />, session);
    void ask();
    expect(screen.getAllByTestId('job-dialog-note').map((n) => n.textContent)).toEqual(REQ.notes);
    expect(input().value).toBe('cache');
    expect(confirm().disabled).toBe(false);
  });

  it('an invalid or taken name disables confirm and says why', () => {
    renderInSession(<JobDialog />, session);
    void ask();
    fireEvent.change(input(), { target: { value: 'Bad Name' } });
    expect(screen.getByText('Use lowercase letters, digits and hyphens, starting with a letter')).toBeInTheDocument();
    expect(confirm().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: 'database' } });
    expect(screen.getByText("'database' is already used")).toBeInTheDocument();
    expect(confirm().disabled).toBe(true);
  });

  it('confirm answers with the edited name', async () => {
    renderInSession(<JobDialog />, session);
    const answer = ask();
    fireEvent.change(input(), { target: { value: 'store-2' } });
    fireEvent.click(confirm());
    await expect(answer).resolves.toEqual({ choice: 'confirm', name: 'store-2' });
  });

  it('Enter in the name field confirms a valid name, and does nothing while the name is refused', async () => {
    renderInSession(<JobDialog />, session);
    const answer = ask();
    fireEvent.change(input(), { target: { value: 'database' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(session.jobDialog.getState().pending).toBe(REQ);
    fireEvent.change(input(), { target: { value: 'store-2' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    await expect(answer).resolves.toEqual({ choice: 'confirm', name: 'store-2' });
  });

  it('marks a refused name invalid and points the field at the reason', () => {
    renderInSession(<JobDialog />, session);
    void ask();
    expect(input()).toHaveAttribute('aria-invalid', 'false');
    expect(input()).not.toHaveAttribute('aria-describedby');
    fireEvent.change(input(), { target: { value: 'Bad Name' } });
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    expect(input()).toHaveAccessibleDescription('Use lowercase letters, digits and hyphens, starting with a letter');
  });

  it('cancel answers decline', async () => {
    renderInSession(<JobDialog />, session);
    const answer = ask();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(answer).resolves.toEqual({ choice: 'decline' });
  });
});
