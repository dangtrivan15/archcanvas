import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, waitFor, within, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogTitle, AlertDialogDescription } from '@/components/ui/alert-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { Menubar, MenubarContent, MenubarItem, MenubarMenu, MenubarTrigger } from '@/components/ui/menubar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { CreateSubsystemDialog } from '@/components/CreateSubsystemDialog';
import { NodeTypeOverlay } from '@/components/layout/NodeTypeOverlay';
import { CommandPalette } from '@/components/shared/CommandPalette';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest, type MountedEmbed } from '../../helpers/guest';

// cmdk's own dialog needs layout APIs happy-dom lacks. This stand-in keeps the one thing under test: it hands `container`
// to a real Radix Portal exactly as cmdk's `Command.Dialog` does, and records what it was given. An embed's palette
// draws its own dialog, so only the website's goes through it.
const cmdkContainers: unknown[] = [];
vi.mock('cmdk', async () => {
  const RadixDialog = await import('@radix-ui/react-dialog');
  const Dialog = ({ open, container, children }: { open: boolean; container?: HTMLElement; children?: React.ReactNode }) => {
    cmdkContainers.push(container);
    return (
      <RadixDialog.Root open={open}>
        <RadixDialog.Portal container={container}>
          <RadixDialog.Content aria-describedby={undefined}>
            <RadixDialog.Title>Command palette</RadixDialog.Title>
            <div data-testid="cmdk-dialog">{children}</div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    );
  };
  const Plain = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Input = () => <input data-testid="cmdk-input" />;
  const Command = Object.assign(Plain, { Dialog, Input, List: Plain, Item: Plain, Group: Plain, Empty: Plain, Separator: Plain, Loading: Plain });
  return { Command, defaultFilter: () => 1 };
});

interface Site {
  name: string;
  /** What the site draws once open, found by this test id. */
  marker: string;
  ui(): ReactElement;
  /** Gets an unopened-by-props site open. */
  open?(r: RenderResult): void;
}

const sites: Site[] = [
  {
    name: 'Dialog',
    marker: 'dialog-content',
    ui: () => (
      <Dialog defaultOpen>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>t</DialogTitle>
          <DialogDescription>d</DialogDescription>
        </DialogContent>
      </Dialog>
    ),
  },
  {
    name: 'AlertDialog',
    marker: 'alert-content',
    ui: () => (
      <AlertDialog defaultOpen>
        <AlertDialogContent data-testid="alert-content">
          <AlertDialogTitle>t</AlertDialogTitle>
          <AlertDialogDescription>d</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>
    ),
  },
  {
    name: 'DropdownMenu',
    marker: 'dropdown-content',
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
    marker: 'context-content',
    ui: () => (
      <ContextMenu>
        <ContextMenuTrigger data-testid="context-trigger">area</ContextMenuTrigger>
        <ContextMenuContent data-testid="context-content"><ContextMenuItem>one</ContextMenuItem></ContextMenuContent>
      </ContextMenu>
    ),
    open: (r) => fireEvent.contextMenu(within(r.container).getByTestId('context-trigger')),
  },
  {
    name: 'Menubar',
    marker: 'menubar-content',
    ui: () => (
      <Menubar value="file">
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarContent data-testid="menubar-content"><MenubarItem>one</MenubarItem></MenubarContent>
        </MenubarMenu>
      </Menubar>
    ),
  },
  {
    name: 'Popover',
    marker: 'popover-content',
    ui: () => (
      <Popover defaultOpen>
        <PopoverTrigger>open</PopoverTrigger>
        <PopoverContent data-testid="popover-content">body</PopoverContent>
      </Popover>
    ),
  },
  {
    name: 'Tooltip',
    marker: 'tooltip-content',
    ui: () => (
      <TooltipProvider>
        <Tooltip defaultOpen>
          <TooltipTrigger>hover</TooltipTrigger>
          <TooltipContent data-testid="tooltip-content">tip</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    ),
  },
  {
    name: 'CreateSubsystemDialog',
    marker: 'create-subsystem-dialog',
    ui: () => <CreateSubsystemDialog open type="core/service" onClose={() => {}} />,
  },
  {
    name: 'NodeTypeOverlay',
    marker: 'node-type-overlay',
    ui: () => <NodeTypeOverlay visible pinned onPin={() => {}} />,
  },
  {
    name: 'CommandPalette',
    marker: 'cmdk-input',
    ui: () => <CommandPalette open onClose={() => {}} />,
  },
];

let session: Session;
beforeEach(() => {
  session = createTestSession();
  cmdkContainers.length = 0;
});
afterEach(cleanup);

/** Waits for the site's marker, looking where `scope` says. */
async function drawn(scope: HTMLElement, marker: string): Promise<HTMLElement> {
  let el: HTMLElement | null = null;
  await waitFor(() => {
    el = scope.querySelector(`[data-testid="${marker}"]`);
    expect(el).not.toBeNull();
  });
  return el!;
}

describe('pop-ups are drawn in the guest\'s container', () => {
  describe.each(sites)('$name', (site) => {
    it('embed: inside the box\'s popups, in the shadow root', async () => {
      const guest: MountedEmbed = mountEmbedGuest();
      const r = renderInGuest(site.ui(), { session, guest });
      site.open?.(r);
      const el = await drawn(guest.popups, site.marker);
      expect(guest.popups.contains(el)).toBe(true);
      expect(guest.app.contains(el)).toBe(false);
      expect(el.getRootNode()).toBe(guest.root);
      expect(document.body.querySelector(`[data-testid="${site.marker}"]`)).toBeNull();
    });

    it('website guest (control): in document.body, outside the render container', async () => {
      const r = renderInSession(site.ui(), session);
      site.open?.(r);
      const el = await drawn(document.body, site.marker);
      expect(r.container.contains(el)).toBe(false);
      expect(el.getRootNode()).toBe(document);
    });
  });

  it('the command palette hands cmdk no container on the website; an embed\'s palette doesn\'t use cmdk\'s dialog', () => {
    const guest = mountEmbedGuest();
    renderInGuest(<CommandPalette open onClose={() => {}} />, { session, guest });
    expect(cmdkContainers).toEqual([]);
    cleanup();
    cmdkContainers.length = 0;
    renderInSession(<CommandPalette open onClose={() => {}} />, session);
    expect(cmdkContainers.at(-1)).toBeUndefined();
  });
});
