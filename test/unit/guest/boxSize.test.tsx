import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ContextMenu } from '@/components/shared/ContextMenu';
import { NodeTypeOverlay } from '@/components/layout/NodeTypeOverlay';
import { ExtendsIndicator } from '@/components/layout/ExtendsIndicator';
import { CommandPalette } from '@/components/shared/CommandPalette';
import * as commands from '@/lib/baseCommands';
import { websiteGuest } from '@/guest';
import { ROOT_CANVAS_KEY, MAIN_CANVAS_FILE } from '@/storage/fileResolver';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';

// Plain DOM stand-ins for cmdk, which needs ResizeObserver and scrollIntoView. A chosen item runs its `onSelect`.
vi.mock('cmdk', async () => {
  const RadixDialog = await import('@radix-ui/react-dialog');
  type P = { children?: ReactNode; className?: string };
  const Command = ({ children }: P) => <div>{children}</div>;
  // Keeps cmdk's Radix Dialog Root, which the palette's title needs.
  const Dialog = ({ open, children }: P & { open: boolean }) =>
    open ? <RadixDialog.Root open><div role="dialog">{children}</div></RadixDialog.Root> : null;
  const Input = () => <input data-testid="cmdk-input" />;
  const Item = ({ children, onSelect }: P & { onSelect?: () => void }) => (
    <div data-testid="cmdk-item" onClick={onSelect}>{children}</div>
  );
  const Plain = ({ children }: P) => <div>{children}</div>;
  return { Command: Object.assign(Command, { Dialog, Input, Item, List: Plain, Group: Plain, Empty: Plain }) };
});

let session: Session;
beforeEach(() => {
  session = createTestSession();
});
afterEach(() => vi.restoreAllMocks());

const rect = (r: { left?: number; top?: number; right?: number; width?: number; height?: number }) =>
  ({ left: 0, top: 0, right: 0, width: 0, height: 0, bottom: 0, x: 0, y: 0, ...r }) as DOMRect;

const noop = () => {};
const menu = (x: number, y: number) => (
  <ContextMenu
    menu={{ target: { kind: 'canvas' }, x, y }}
    onClose={noop}
    onCanvasFitView={noop}
    onNodeEditProperties={noop}
    onNodeAddNote={noop}
    onNodeDelete={noop}
    onRefNodeDiveIn={noop}
    onEdgeEdit={noop}
    onEdgeDelete={noop}
  />
);

describe('the context menu is placed against the guest\'s box', () => {
  /** The menu is 200 x 100; every other element reports `box`, which only the embed's box is asked for. */
  function stubRects(box: DOMRect) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'context-menu' ? rect({ width: 200, height: 100 }) : box;
    });
  }

  it('in an embed, left and top are in box coordinates and inside the box', () => {
    const embed = mountEmbedGuest();
    stubRects(rect({ left: 100, top: 50, width: 400, height: 300 }));
    renderInGuest(menu(480, 320), { session, guest: embed });
    const el = within(embed.box).getByTestId('context-menu');
    // (480 - 100, 320 - 50) = (380, 270) would end outside the box, so it moves back: 400 - 200 - 8, 300 - 100 - 8.
    expect(el.style.left).toBe('192px');
    expect(el.style.top).toBe('192px');
  });

  it('in an embed, a menu inside the box keeps the pointer\'s place relative to the box', () => {
    const embed = mountEmbedGuest();
    stubRects(rect({ left: 100, top: 50, width: 400, height: 300 }));
    renderInGuest(menu(160, 90), { session, guest: embed });
    const el = within(embed.box).getByTestId('context-menu');
    expect(el.style.left).toBe('60px');
    expect(el.style.top).toBe('40px');
  });

  it('on the website, the numbers are the window\'s, as before', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    stubRects(rect({ left: 100, top: 50, width: 400, height: 300 }));
    renderInSession(menu(480, 320), session);
    const el = screen.getByTestId('context-menu');
    expect(el.style.left).toBe('480px');
    expect(el.style.top).toBe('320px');
    act(() => {});
  });
});

describe('the Add Node overlay is placed against the guest\'s box', () => {
  const anchor = () => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => rect({ right: 300, top: 120 });
    return { current: el };
  };
  const listBox = (overlay: HTMLElement) => overlay.querySelector<HTMLElement>('.overflow-y-auto')!;
  const panel = (overlay: HTMLElement) => overlay.querySelector<HTMLElement>('.w-80')!;

  it('in an embed, its place is relative to the box and its heights use 100cqh', () => {
    const embed = mountEmbedGuest();
    embed.box.getBoundingClientRect = () => rect({ left: 100, top: 50, width: 800, height: 600 });
    renderInGuest(<NodeTypeOverlay visible pinned={false} anchorRef={anchor()} onPin={noop} />, { session, guest: embed });
    const overlay = within(embed.box).getByTestId('node-type-overlay');
    expect(overlay.style.left).toBe('200px');
    expect(overlay.style.top).toBe('70px');
    expect(panel(overlay).style.maxHeight).toBe('calc(100cqh - 86px)');
    expect(listBox(overlay).style.maxHeight).toBe('calc(100cqh - 170px)');
  });

  it('on the website, its place and heights are today\'s', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    renderInSession(<NodeTypeOverlay visible pinned={false} anchorRef={anchor()} onPin={noop} />, session);
    const overlay = screen.getByTestId('node-type-overlay');
    expect(overlay.style.left).toBe('300px');
    expect(overlay.style.top).toBe('120px');
    expect(panel(overlay).style.maxHeight).toBe('calc(100vh - 136px)');
    expect(listBox(overlay).style.maxHeight).toBe('calc(100vh - 220px)');
  });
});

describe('View on GitHub opens through the guest\'s opener', () => {
  function pinnedBase() {
    const root = { data: { apiVersion: 'v1', extends: 'core', project: { name: 'Cloud' } }, filePath: MAIN_CANVAS_FILE, diskHash: 'h' };
    session.file.setState({
      extendsBase: 'core',
      project: { root, canvases: new Map([[ROOT_CANVAS_KEY, root]]), byFile: new Map([[MAIN_CANVAS_FILE, root]]), errors: [], extends: 'core' },
    } as never);
    session.base.setState({ status: 'ready', baseName: 'core', canvases: new Map(), issues: [], version: 1 });
    // The pin's rev lives on the root's `projects` entry, which is what makes the indicator a menu.
    (root.data as Record<string, unknown>).projects = { core: { git: 'https://github.com/acme/core', rev: '3f2a9c1d4e5b6a7988776655443322110fedcba9' } };
  }

  it('ExtendsIndicator: an embed\'s opener gets the tree URL, and window.open is not called', () => {
    pinnedBase();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const embed = mountEmbedGuest();
    renderInGuest(<ExtendsIndicator />, { session, guest: embed });
    fireEvent.pointerDown(within(embed.box).getByTestId('extends-indicator'), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(within(embed.box).getByText('View on GitHub'));
    expect(embed.opened).toEqual(['https://github.com/acme/core/tree/3f2a9c1d4e5b6a7988776655443322110fedcba9']);
    expect(open).not.toHaveBeenCalled();
  });

  it('ExtendsIndicator: on the website it is window.open with no opener', () => {
    pinnedBase();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderInSession(<ExtendsIndicator />, session);
    fireEvent.pointerDown(screen.getByTestId('extends-indicator'), { button: 0, ctrlKey: false, pointerType: 'mouse' });
    fireEvent.click(screen.getByText('View on GitHub'));
    expect(open).toHaveBeenCalledWith('https://github.com/acme/core/tree/3f2a9c1d4e5b6a7988776655443322110fedcba9', '_blank', 'noopener');
  });

  it('the palette: its action hands the embed\'s opener to the command, and the website\'s on the website', async () => {
    pinnedBase();
    const view = vi.spyOn(commands, 'viewBaseOnGitHub').mockReturnValue();
    const embed = mountEmbedGuest();
    const { unmount } = renderInGuest(<CommandPalette open onClose={noop} />, { session, guest: embed });
    await act(async () => {});
    const choose = (root: HTMLElement | typeof document.body) =>
      fireEvent.click(within(root).getAllByTestId('cmdk-item').find((i) => i.textContent?.includes('View base project on GitHub'))!);
    choose(embed.box);
    expect(view.mock.calls.at(-1)?.[0]).toBe(session);
    expect(view.mock.calls.at(-1)?.[1]).toBe(embed.guest.openExternal);
    unmount();

    renderInSession(<CommandPalette open onClose={noop} />, session);
    await act(async () => {});
    choose(document.body);
    expect(view.mock.calls.at(-1)?.[1]).toBe(websiteGuest().openExternal);
  });
});
