import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

const titled: Record<string, () => ReactElement> = {
  Dialog: () => (
    <Dialog defaultOpen>
      <DialogContent data-testid="content">
        <DialogTitle>Rename</DialogTitle>
        <DialogDescription>Pick a name</DialogDescription>
      </DialogContent>
    </Dialog>
  ),
  AlertDialog: () => (
    <AlertDialog defaultOpen>
      <AlertDialogContent data-testid="content">
        <AlertDialogTitle>Delete</AlertDialogTitle>
        <AlertDialogDescription>Sure?</AlertDialogDescription>
      </AlertDialogContent>
    </AlertDialog>
  ),
};

const untitled = (): ReactElement => (
  <Dialog defaultOpen>
    <DialogContent data-testid="content" aria-describedby={undefined}>
      <p>no title here</p>
    </DialogContent>
  </Dialog>
);

let error: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const titleWarnings = () => error.mock.calls.filter((args: unknown[]) => String(args[0]).includes('requires a `DialogTitle`')).length;
const descriptionWarnings = () => warn.mock.calls.filter((args: unknown[]) => String(args[0]).includes('Missing `Description`')).length;

describe('Radix\'s accessibility warnings look in the content\'s own root', () => {
  describe.each(Object.keys(titled))('%s with a title and a description', (name) => {
    it('embed: no title or description warning', async () => {
      const guest = mountEmbedGuest();
      renderInGuest(titled[name](), { session: createTestSession(), guest });
      await waitFor(() => expect(guest.popups.querySelector('[data-testid="content"]')).not.toBeNull());
      expect(titleWarnings()).toBe(0);
      expect(descriptionWarnings()).toBe(0);
    });

    it('website guest (control): none either', async () => {
      renderInSession(titled[name](), createTestSession());
      await waitFor(() => expect(document.body.querySelector('[data-testid="content"]')).not.toBeNull());
      expect(titleWarnings()).toBe(0);
      expect(descriptionWarnings()).toBe(0);
    });
  });

  describe('a Dialog with no title', () => {
    it('embed: still warns', async () => {
      const guest = mountEmbedGuest();
      renderInGuest(untitled(), { session: createTestSession(), guest });
      await waitFor(() => expect(titleWarnings()).toBe(1));
    });

    it('website guest: still warns', async () => {
      renderInSession(untitled(), createTestSession());
      await waitFor(() => expect(titleWarnings()).toBe(1));
    });
  });
});
