import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, waitFor, within, type RenderResult } from '@testing-library/react';
import { useState, type ReactElement, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { CreateSubsystemDialog } from '@/components/CreateSubsystemDialog';
import { CommandPalette } from '@/components/shared/CommandPalette';
import type { Session } from '@/session';
import { websiteGuest } from '@/guest';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest, type MountedEmbed } from '../../helpers/guest';

// cmdk needs layout APIs happy-dom lacks (ResizeObserver, scrollIntoView). `Command.Dialog` below is cmdk 1.1.1's own
// (`dist/index.mjs`), rebuilt on the real Radix Dialog: its Root is given only `open` and `onOpenChange`, so it is modal.
// `Command` is callable, as cmdk's is: the palette's box branch renders it inside its own Radix Dialog.
vi.mock('cmdk', async () => {
  const RadixDialog = await import('@radix-ui/react-dialog');
  type P = { children?: ReactNode; className?: string };
  const Command = ({ children, className }: P & { label?: string; shouldFilter?: boolean }) => (
    <div cmdk-root="" className={className}>{children}</div>
  );
  const Dialog = ({
    open,
    onOpenChange,
    overlayClassName,
    contentClassName,
    container,
    ...rest
  }: P & {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    overlayClassName?: string;
    contentClassName?: string;
    container?: HTMLElement;
    label?: string;
    shouldFilter?: boolean;
  }) => (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal container={container}>
        <RadixDialog.Overlay cmdk-overlay="" className={overlayClassName} />
        <RadixDialog.Content aria-label={rest.label} cmdk-dialog="" className={contentClassName}>
          <Command {...rest} />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
  const Input = ({ value, onValueChange }: { value?: string; onValueChange?: (v: string) => void }) => (
    <input cmdk-input="" value={value ?? ''} onChange={(e) => onValueChange?.(e.target.value)} />
  );
  const Plain = ({ children, className }: P) => <div className={className}>{children}</div>;
  return { Command: Object.assign(Command, { Dialog, Input, List: Plain, Group: Plain, Item: Plain, Empty: Plain }) };
});

const alertDialog = (onOpenChange?: (open: boolean) => void) => (
  <AlertDialog defaultOpen onOpenChange={onOpenChange}>
    <AlertDialogContent data-testid="alert-content">
      <AlertDialogTitle>Delete</AlertDialogTitle>
      <AlertDialogDescription>Sure?</AlertDialogDescription>
      <AlertDialogCancel>Cancel</AlertDialogCancel>
      <AlertDialogAction>Delete</AlertDialogAction>
    </AlertDialogContent>
  </AlertDialog>
);

/** Holds `open` for a site that takes it, and closes when the site asks to. */
function Closable({ children }: { children: (open: boolean, close: () => void) => ReactElement }) {
  const [open, setOpen] = useState(true);
  return children(open, () => setOpen(false));
}

interface Site {
  name: string;
  /** Selects the open pop-up's own element. */
  content: string;
  /** The colour class of the site's dim; the menus have none. */
  dim?: string;
  ui(): ReactElement;
  /** Gets a site open that the props can't open. */
  open?(scope: HTMLElement): void;
}

const sites: Site[] = [
  {
    name: 'Dialog',
    content: '[data-testid="dialog-content"]',
    dim: 'bg-black/50',
    ui: () => (
      <Dialog defaultOpen>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>Pick a name</DialogDescription>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>
    ),
  },
  {
    name: 'AlertDialog',
    content: '[data-testid="alert-content"]',
    dim: 'bg-black/50',
    ui: () => alertDialog(),
  },
  {
    name: 'DropdownMenu',
    content: '[data-testid="dropdown-content"]',
    ui: () => (
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent data-testid="dropdown-content"><DropdownMenuItem>one</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
    ),
  },
  {
    // Radix's context menu has no `open` prop: it opens on the trigger's `contextmenu` event.
    name: 'ContextMenu',
    content: '[data-testid="context-content"]',
    ui: () => (
      <ContextMenu>
        <ContextMenuTrigger data-testid="context-trigger">area</ContextMenuTrigger>
        <ContextMenuContent data-testid="context-content"><ContextMenuItem>one</ContextMenuItem></ContextMenuContent>
      </ContextMenu>
    ),
    open: (scope) => fireEvent.contextMenu(within(scope).getByTestId('context-trigger')),
  },
  {
    name: 'CreateSubsystemDialog',
    content: '[data-testid="create-subsystem-dialog"]',
    dim: 'bg-black/40',
    ui: () => <Closable>{(open, close) => <CreateSubsystemDialog open={open} type="core/service" onClose={close} />}</Closable>,
  },
  {
    name: 'CommandPalette',
    content: '[cmdk-dialog]',
    dim: 'bg-black/40',
    ui: () => <Closable>{(open, close) => <CommandPalette open={open} onClose={close} />}</Closable>,
  },
];

const dimIn = (scope: ParentNode, colour: string) => scope.querySelector(`[class~="${colour}"]`);

/** Waits for `selector` to be drawn in `scope`. */
async function drawn(scope: ParentNode, selector: string): Promise<HTMLElement> {
  let el: HTMLElement | null = null;
  await waitFor(() => {
    el = scope.querySelector<HTMLElement>(selector);
    expect(el).not.toBeNull();
  });
  return el!;
}

/**
 * Radix starts listening for outside pointer-downs a tick after a layer mounts. A closed modal stays drawn while it fades
 * out, so whether one stayed open is asked of its `onOpenChange`, not of the DOM.
 */
const outsideListening = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** What a test needs from either guest: where pop-ups are drawn, and the focused element there. */
interface Mounted {
  name: string;
  render(ui: ReactElement): RenderResult;
  /** Where the workbench's own elements are rendered. */
  scope: HTMLElement;
  popups: ParentNode;
  active(): Element | null;
  embed?: MountedEmbed;
}

let session: Session;
/** A control of the host page's own, outside the box. */
let hostButton: HTMLButtonElement;

const GUESTS: { name: string; mount(): Mounted }[] = [
  {
    name: 'embed',
    mount: () => {
      const embed = mountEmbedGuest();
      return {
        name: 'embed',
        render: (ui) => renderInGuest(ui, { session, guest: embed }),
        scope: embed.app,
        popups: embed.popups,
        active: () => embed.root.activeElement,
        embed,
      };
    },
  },
  {
    name: 'website',
    mount: () => ({
      name: 'website',
      render: (ui) => renderInSession(ui, session),
      scope: document.body,
      popups: document.body,
      active: () => document.activeElement,
    }),
  },
];

beforeEach(() => {
  session = createTestSession();
  hostButton = document.createElement('button');
  hostButton.textContent = 'host page';
  document.body.appendChild(hostButton);
});
afterEach(() => {
  cleanup();
  hostButton.remove();
  vi.restoreAllMocks();
});

describe('holdModal', () => {
  it('embed: the app is inert from the first hold to the last release, and a second release counts for nothing', () => {
    const embed = mountEmbedGuest();
    expect(embed.guest.modal).toBe('box');
    const first = embed.guest.holdModal();
    const second = embed.guest.holdModal();
    expect(embed.app.inert).toBe(true);
    first();
    first();
    expect(embed.app.inert).toBe(true);
    second();
    expect(embed.app.inert).toBe(false);
    const again = embed.guest.holdModal();
    expect(embed.app.inert).toBe(true);
    again();
    expect(embed.app.inert).toBe(false);
  });

  /** A box with a button in its app and a field in its pop-ups, the button focused, as a pop-up is about to open. */
  function focusedBox() {
    const embed = mountEmbedGuest();
    const button = document.createElement('button');
    embed.app.appendChild(button);
    const field = document.createElement('input');
    embed.popups.appendChild(field);
    act(() => button.focus());
    return { embed, button, field };
  }

  it('embed: the last release gives focus back to what had it in the box, when the pop-up took the focus with it', () => {
    const { embed, button, field } = focusedBox();
    const first = embed.guest.holdModal();
    const second = embed.guest.holdModal();
    act(() => field.focus());
    act(() => field.remove());
    expect(embed.root.activeElement).toBeNull();
    first();
    expect(embed.root.activeElement).toBeNull();
    second();
    expect(embed.root.activeElement).toBe(button);
  });

  it('embed: focus goes to the box itself when what had it is gone', () => {
    const { embed, button, field } = focusedBox();
    const release = embed.guest.holdModal();
    act(() => field.focus());
    button.remove();
    act(() => field.remove());
    release();
    expect(embed.root.activeElement).toBe(embed.box);
  });

  it('embed: focus the closing left somewhere is left there', () => {
    const { embed, field } = focusedBox();
    const other = document.createElement('button');
    embed.popups.appendChild(other);
    const release = embed.guest.holdModal();
    act(() => field.focus());
    act(() => other.focus());
    release();
    expect(embed.root.activeElement).toBe(other);
  });

  it('embed: after a press outside the box, the release leaves focus where the press put it', () => {
    const { embed, field } = focusedBox();
    const release = embed.guest.holdModal();
    act(() => field.focus());
    // WebKit focuses no clicked button: the press leaves focus on <body>.
    hostButton.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    act(() => field.remove());
    expect(document.activeElement).toBe(document.body);
    release();
    expect(document.activeElement).toBe(document.body);
    expect(embed.root.activeElement).toBeNull();
  });

  it('embed: a press back in the box after one outside it gives the release back its focus in the box', () => {
    const { embed, button, field } = focusedBox();
    const release = embed.guest.holdModal();
    act(() => field.focus());
    // The press outside left the pop-up open (a pop-up that prevents its outside dismissal); the next press is in it.
    hostButton.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    field.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
    act(() => field.remove());
    expect(embed.root.activeElement).toBeNull();
    release();
    expect(embed.root.activeElement).toBe(button);
  });

  it('website guest (control): page-modal, and a hold makes nothing inert', () => {
    const guest = websiteGuest();
    expect(guest.modal).toBe('page');
    const release = guest.holdModal();
    expect(document.querySelector('[inert]')).toBeNull();
    release();
    expect(document.querySelector('[inert]')).toBeNull();
  });
});

// The box's own dialogs and its palette: closed by Escape, they leave focus where it was in the box as they opened, as
// on the canvas when ⌘K opens the palette, so the box's keys still reach it.
describe('closing a box pop-up by Escape leaves focus in the box', () => {
  it.each(['Dialog', 'CommandPalette'])('%s: focus goes back to what had it as it opened', async (name) => {
    const site = sites.find((s) => s.name === name)!;
    const Holder = ({ open }: { open: boolean }) => (
      <>
        <button data-testid="before">canvas</button>
        {open && site.ui()}
      </>
    );
    const guest = mountEmbedGuest();
    const view = renderInGuest(<Holder open={false} />, { session, guest });
    const before = within(guest.app).getByTestId('before');
    act(() => before.focus());

    view.rerender(<Holder open />);
    const content = await drawn(guest.popups, site.content);
    await waitFor(() => expect(content.contains(guest.root.activeElement)).toBe(true));
    fireEvent.keyDown(guest.root.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(guest.popups.querySelector(site.content)).toBeNull());
    expect(guest.root.activeElement).toBe(before);
  });
});

describe('an embed\'s pop-ups are modal to its box, not to the host\'s page', () => {
  describe.each(sites)('$name', (site) => {
    it('embed: the host page is untouched, the app is inert, and focus is in the pop-up', async () => {
      const guest = mountEmbedGuest();
      renderInGuest(site.ui(), { session, guest });
      site.open?.(guest.app);
      const content = await drawn(guest.popups, site.content);

      expect(document.body.style.pointerEvents).toBe('');
      expect(document.body).not.toHaveAttribute('data-scroll-locked');
      expect(hostButton).not.toHaveAttribute('aria-hidden');

      expect(guest.app.inert).toBe(true);
      if (site.dim) {
        const dim = dimIn(guest.root, site.dim);
        expect(dim).not.toBeNull();
        expect(guest.popups.contains(dim)).toBe(true);
      }
      await waitFor(() => expect(content.contains(guest.root.activeElement)).toBe(true));

      act(() => hostButton.focus());
      expect(document.activeElement).toBe(hostButton);
    });

    it('embed: Escape closes it, and the app is no longer inert', async () => {
      const guest = mountEmbedGuest();
      renderInGuest(site.ui(), { session, guest });
      site.open?.(guest.app);
      const content = await drawn(guest.popups, site.content);
      await waitFor(() => expect(content.contains(guest.root.activeElement)).toBe(true));
      expect(guest.app.inert).toBe(true);

      fireEvent.keyDown(guest.root.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(guest.popups.querySelector(site.content)).toBeNull());
      expect(guest.app.inert).toBe(false);
    });

    it('website guest (control): modal to the page, as today', async () => {
      const r = renderInSession(site.ui(), session);
      site.open?.(r.container);
      const content = await drawn(document.body, site.content);

      expect(document.body.style.pointerEvents).toBe('none');
      expect(document.body).toHaveAttribute('data-scroll-locked');
      expect(hostButton).toHaveAttribute('aria-hidden', 'true');
      if (site.dim) expect(dimIn(document.body, site.dim)).not.toBeNull();
      await waitFor(() => expect(content.contains(document.activeElement)).toBe(true));

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitFor(() => expect(document.body.querySelector(site.content)).toBeNull());
      expect(document.body.style.pointerEvents).toBe('');
    });
  });
});

describe.each(GUESTS)('box-modal parts behave as the page-modal ones: $name guest', ({ mount }) => {
  let w: Mounted;
  beforeEach(() => {
    w = mount();
  });

  it('AlertDialog: an alertdialog with Cancel focused; outside pointer-downs leave it open; Cancel closes it', async () => {
    const openChange = vi.fn();
    w.render(alertDialog(openChange));
    const content = await drawn(w.popups, sites[1].content);
    expect(content).toHaveAttribute('role', 'alertdialog');
    const cancel = within(content).getByText('Cancel');
    await waitFor(() => expect(w.active()).toBe(cancel));

    await outsideListening();
    fireEvent.pointerDown(dimIn(w.popups, 'bg-black/50')!);
    fireEvent.pointerDown(hostButton);
    expect(openChange).not.toHaveBeenCalled();

    fireEvent.click(cancel);
    expect(openChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(w.popups.querySelector(sites[1].content)).toBeNull());
    if (w.embed) expect(w.embed.app.inert).toBe(false);
  });

  // The app stops being inert as the menu unmounts; Radix gives focus back a tick later, so the trigger can take it.
  it('DropdownMenu: closing it gives focus back to its trigger', async () => {
    w.render(
      <DropdownMenu>
        <DropdownMenuTrigger>menu</DropdownMenuTrigger>
        <DropdownMenuContent data-testid="dropdown-content"><DropdownMenuItem>one</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>,
    );
    const trigger = within(w.scope).getByText('menu');
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const menu = await drawn(w.popups, '[data-testid="dropdown-content"]');
    await waitFor(() => expect(menu.contains(w.active())).toBe(true));

    fireEvent.keyDown(w.active()!, { key: 'Escape' });
    await waitFor(() => expect(w.active()).toBe(trigger));
  });

  it('Dialog: a click on the dim closes it', async () => {
    w.render(sites[0].ui());
    await drawn(w.popups, sites[0].content);
    const dim = w.popups.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!;
    expect(dim).not.toBeNull();

    await outsideListening();
    fireEvent.pointerDown(dim);
    fireEvent.click(dim);
    await waitFor(() => expect(w.popups.querySelector(sites[0].content)).toBeNull());
    if (w.embed) expect(w.embed.app.inert).toBe(false);
  });

  /** Is the page (website) or the app (embed) still held? */
  const held = () => (w.embed ? w.embed.app.inert : document.body.style.pointerEvents === 'none');

  function MenuAndDialog({ menu, dialog }: { menu: boolean; dialog: boolean }) {
    // Both are held open by their props alone, so each closes only when the test says.
    return (
      <>
        <DropdownMenu open={menu} onOpenChange={() => {}}>
          <DropdownMenuTrigger>menu</DropdownMenuTrigger>
          <DropdownMenuContent data-testid="dropdown-content"><DropdownMenuItem>one</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={dialog} onOpenChange={() => {}}>
          <DialogContent data-testid="dialog-content">
            <DialogTitle>Rename</DialogTitle>
            <DialogDescription>Pick a name</DialogDescription>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  it.each([
    ['the Dialog', { menu: true, dialog: false }, 'dialog-content', 'dropdown-content'],
    ['the menu', { menu: false, dialog: true }, 'dropdown-content', 'dialog-content'],
  ] as const)('a Dialog opened over a DropdownMenu: held until both have closed (%s first)', async (_, after, gone, left) => {
    const r = w.render(<MenuAndDialog menu dialog={false} />);
    await drawn(w.popups, '[data-testid="dropdown-content"]');
    expect(held()).toBe(true);

    r.rerender(<MenuAndDialog menu dialog />);
    await drawn(w.popups, '[data-testid="dialog-content"]');
    expect(held()).toBe(true);

    r.rerender(<MenuAndDialog {...after} />);
    await waitFor(() => expect(w.popups.querySelector(`[data-testid="${gone}"]`)).toBeNull());
    expect(w.popups.querySelector(`[data-testid="${left}"]`)).not.toBeNull();
    expect(held()).toBe(true);

    r.rerender(<MenuAndDialog menu={false} dialog={false} />);
    await waitFor(() => expect(w.popups.querySelector(`[data-testid="${left}"]`)).toBeNull());
    expect(held()).toBe(false);
  });

  it('Escape closes only the topmost: a menu opened in a Dialog, then the Dialog', async () => {
    const dialogChange = vi.fn();
    w.render(
      <Dialog defaultOpen onOpenChange={dialogChange}>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>Pick a name</DialogDescription>
          <DropdownMenu>
            <DropdownMenuTrigger>menu</DropdownMenuTrigger>
            <DropdownMenuContent data-testid="dropdown-content"><DropdownMenuItem>one</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </DialogContent>
      </Dialog>,
    );
    const dialog = await drawn(w.popups, '[data-testid="dialog-content"]');
    fireEvent.keyDown(within(dialog).getByText('menu'), { key: 'Enter' });
    const menu = await drawn(w.popups, '[data-testid="dropdown-content"]');
    await waitFor(() => expect(menu.contains(w.active())).toBe(true));

    fireEvent.keyDown(w.active()!, { key: 'Escape' });
    await waitFor(() => expect(w.popups.querySelector('[data-testid="dropdown-content"]')).toBeNull());
    expect(dialogChange).not.toHaveBeenCalled();
    expect(held()).toBe(true);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(dialogChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(w.popups.querySelector('[data-testid="dialog-content"]')).toBeNull());
    expect(held()).toBe(false);
  });

  it('CommandPalette: the box branch draws what cmdk\'s dialog draws', async () => {
    w.render(<CommandPalette open onClose={() => {}} />);
    const content = await drawn(w.popups, '[cmdk-dialog]');
    expect(content).toHaveAttribute('aria-label', 'Command palette');
    expect(content).toHaveClass('w-full', 'max-w-xl');
    expect(content.querySelector('[cmdk-root]')).toHaveClass('fixed', 'inset-0', 'z-50', 'flex', 'pt-[15vh]');
    expect(dimIn(w.popups, 'bg-black/40')).toHaveClass('fixed', 'inset-0', 'z-40');
    await waitFor(() => expect(w.active()).toBe(content.querySelector('[cmdk-input]')));
  });

  it('CommandPalette: titled and described in its own root, so Radix warns of neither', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    w.render(<CommandPalette open onClose={() => {}} />);
    const content = await drawn(w.popups, '[cmdk-dialog]');
    const root = content.getRootNode() as Document | ShadowRoot;
    expect(root.getElementById(content.getAttribute('aria-labelledby')!)).toHaveTextContent('Command palette');
    expect(root.getElementById(content.getAttribute('aria-describedby')!)).toHaveTextContent('Search commands, nodes, and entities');
    const said = (spy: typeof error, wording: RegExp) => spy.mock.calls.filter((args: unknown[]) => wording.test(String(args[0])));
    expect(said(error, /requires a `DialogTitle`/)).toEqual([]);
    expect(said(warn, /Missing `Description`/)).toEqual([]);
  });
});
