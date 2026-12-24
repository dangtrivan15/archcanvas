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

const noTitle = (): ReactElement => (
  <AlertDialog defaultOpen>
    <AlertDialogContent data-testid="content">
      <AlertDialogDescription>Sure?</AlertDialogDescription>
    </AlertDialogContent>
  </AlertDialog>
);

const noDescription = (): ReactElement => (
  <AlertDialog defaultOpen>
    <AlertDialogContent data-testid="content">
      <AlertDialogTitle>Delete</AlertDialogTitle>
    </AlertDialogContent>
  </AlertDialog>
);

/** AlertDialog's own warning. Radix's Dialog under it also words its own, so a description-less AlertDialog logs both. */
const alertDescriptionWarnings = () => warn.mock.calls.filter((args: unknown[]) => String(args[0]).includes('requires a description')).length;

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

const titleWarningsMatching = (wording: RegExp) => error.mock.calls.filter((args: unknown[]) => wording.test(String(args[0]))).length;
// Dialog names its title `DialogTitle`, AlertDialog `AlertDialogTitle`.
const titleWarnings = () => titleWarningsMatching(/requires a `(Alert)?DialogTitle`/);
const alertTitleWarnings = () => titleWarningsMatching(/`AlertDialogContent` requires a `AlertDialogTitle`/);
// Dialog words it "Missing `Description`", AlertDialog "requires a description".
const descriptionWarnings = () =>
  warn.mock.calls.filter((args: unknown[]) => /Missing `Description`|requires a description/.test(String(args[0]))).length;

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
      expect(descriptionWarnings()).toBe(0);
    });

    it('website guest: still warns', async () => {
      renderInSession(untitled(), createTestSession());
      await waitFor(() => expect(titleWarnings()).toBe(1));
      expect(descriptionWarnings()).toBe(0);
    });
  });

  describe('an AlertDialog with no title', () => {
    it('embed: still warns, naming the AlertDialog\'s parts', async () => {
      const guest = mountEmbedGuest();
      renderInGuest(noTitle(), { session: createTestSession(), guest });
      await waitFor(() => expect(alertTitleWarnings()).toBe(1));
      expect(titleWarnings()).toBe(1);
    });

    it('website guest: the same', async () => {
      renderInSession(noTitle(), createTestSession());
      await waitFor(() => expect(alertTitleWarnings()).toBe(1));
      expect(titleWarnings()).toBe(1);
    });
  });

  describe('an AlertDialog with no description', () => {
    it('embed: still warns', async () => {
      const guest = mountEmbedGuest();
      renderInGuest(noDescription(), { session: createTestSession(), guest });
      // An embed's AlertDialog is built on Dialog's parts, so the warning is Dialog's.
      await waitFor(() => expect(descriptionWarnings()).toBe(1));
    });

    it('website guest: still warns', async () => {
      renderInSession(noDescription(), createTestSession());
      await waitFor(() => expect(alertDescriptionWarnings()).toBe(1));
    });
  });
});
