import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, within, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';

// Plain DOM stand-ins for cmdk, which needs ResizeObserver and scrollIntoView. `Command` is callable, as cmdk's is: an
// embed's palette draws it in a dialog of its own.
// Dialog keeps cmdk's Radix Dialog Root, which the palette's title needs.
vi.mock('cmdk', async () => {
  const RadixDialog = await import('@radix-ui/react-dialog');
  type P = { children?: import('react').ReactNode };
  const Dialog = ({ open, children }: P & { open: boolean }) =>
    open ? <RadixDialog.Root open><div role="dialog">{children}</div></RadixDialog.Root> : null;
  const Input = ({ value, onValueChange }: { value?: string; onValueChange?: (v: string) => void }) => (
    <input data-testid="cmdk-input" value={value ?? ''} onChange={(e) => onValueChange?.(e.target.value)} />
  );
  const Group = ({ children }: P) => <div>{children}</div>;
  const Item = ({ children, onSelect, value }: P & { onSelect?: () => void; value?: string }) => (
    <div data-testid="cmdk-item" data-value={value} onClick={onSelect}>{children}</div>
  );
  const Plain = ({ children }: P) => <div>{children}</div>;
  return { Command: Object.assign(Plain, { Dialog, Input, Group, Item, List: Plain, Empty: Plain }) };
});
vi.mock('@/export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/export')>()),
  exportAndSave: vi.fn(async () => true),
}));

import { ExportDialog } from '@/components/ExportDialog';
import { CommandPalette } from '@/components/shared/CommandPalette';
import { exportAndSave } from '@/export';
import { useUiStore } from '@/store/uiStore';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

let session: Session;
const initialUi = useUiStore.getState();
beforeEach(() => {
  session = createTestSession();
  useUiStore.setState(initialUi, true);
  vi.mocked(exportAndSave).mockClear();
});

interface Mounted {
  render(ui: ReactElement): RenderResult;
  /** Where the workbench's own elements are found. */
  scope: HTMLElement;
  /** Where the export clone is to be measured. */
  popups: HTMLElement;
}

const GUESTS: { name: string; mount: () => Mounted }[] = [
  {
    name: 'embed',
    mount: () => {
      const embed = mountEmbedGuest();
      return { render: (ui) => renderInGuest(ui, { session, guest: embed }), scope: embed.box, popups: embed.popups };
    },
  },
  {
    name: 'website',
    mount: () => ({ render: (ui) => renderInSession(ui, session), scope: document.body, popups: document.body }),
  },
];

describe.each(GUESTS)("an export measures its clone in the guest's pop-up parent: $name guest", ({ mount }) => {
  let w: Mounted;
  beforeEach(() => {
    w = mount();
  });

  it('from the Export dialog', async () => {
    useUiStore.setState({ showExportDialog: true });
    w.render(<ExportDialog />);
    // The dialog is drawn in document.body, or in the box once pop-ups go to the guest's container.
    const button = [document.body, w.scope]
      .map((el) => within(el).queryByRole('button', { name: 'Export' }))
      .find(Boolean)!;
    await act(async () => void fireEvent.click(button));
    expect(exportAndSave).toHaveBeenCalledWith(session, { format: 'svg' }, w.popups);
  });

  it.each([
    ['Export as SVG', 'svg'],
    ['Export as Markdown', 'markdown'],
  ])('from the palette: %s', async (title, format) => {
    w.render(<CommandPalette open onClose={vi.fn()} />);
    const item = within(w.scope).getAllByTestId('cmdk-item').find((i) => i.textContent?.includes(title))!;
    await act(async () => void fireEvent.click(item));
    await vi.waitFor(() => expect(exportAndSave).toHaveBeenCalledWith(session, { format }, w.popups));
  });
});
