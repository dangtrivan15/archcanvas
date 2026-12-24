import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, within, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { LeftToolbar } from '@/components/layout/LeftToolbar';
import { cancelDrag, isDragging } from '@/lib/pointerDrag';
import { InMemoryFileSystem } from '@/platform/inMemoryFileSystem';
import { memorySource } from '@/platform/projectSource';
import type { Session } from '@/session';
import { createTestSession, renderInSession } from '../../../helpers/session';
import { mountEmbedGuest, renderInGuest, type MountedEmbed } from '../../../helpers/guest';

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.file.setState({ source: memorySource(new InMemoryFileSystem('p')) });
  // jsdom-less layout: the toolbar only needs a scroll area.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cancelDrag();
  cleanup();
  session.file.setState({ source: null });
});

const OVERLAY = '[data-testid="node-type-overlay"]';

/** Every node from `el` up to the window, through any shadow root: the path a browser gives an event that began at `el`. */
function pathFrom(el: Element): EventTarget[] {
  const path: EventTarget[] = [];
  for (let node: Node | null = el; node; node = node instanceof ShadowRoot ? node.host : node.parentNode) path.push(node);
  path.push(window);
  return path;
}

/**
 * A click as `window` sees one that began at `origin`, in the box. A browser retargets `target` to the shadow host for
 * a listener outside the shadow root and keeps where the click began in `composedPath()`; happy-dom doesn't retarget
 * (design section 8). So: dispatch at the host, with the path a browser gives. The overlay is drawn in `document.body`
 * until pop-ups go to the guest's container, so a click on it is faked as `window` sees one once it is drawn in the box.
 */
function clickFrom(embed: MountedEmbed, origin: Element): void {
  const e = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, 'composedPath', { value: () => pathFrom(origin) });
  act(() => void embed.host.dispatchEvent(e));
  expect(e.target).toBe(embed.host);
}

function press(el: Element, key: string): void {
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true })));
}

interface Mounted {
  render(ui: ReactElement): RenderResult;
  /** Where the toolbar's elements are found. */
  scope: HTMLElement;
  /** A click that began at `el`, as the window's listener sees it. */
  click(el: Element): void;
  /** The overlay, wherever it is drawn. */
  overlay(): HTMLElement | null;
}

const GUESTS: { name: string; mount: () => Mounted }[] = [
  {
    name: 'embed',
    mount: () => {
      const embed = mountEmbedGuest();
      return {
        render: (ui) => renderInGuest(ui, { session, guest: embed }),
        scope: embed.box,
        click: (el) => clickFrom(embed, el),
        overlay: () => document.querySelector<HTMLElement>(OVERLAY) ?? embed.root.querySelector<HTMLElement>(OVERLAY),
      };
    },
  },
  {
    name: 'website',
    mount: () => ({
      render: (ui) => renderInSession(ui, session),
      scope: document.body,
      click: (el) => fireEvent.click(el),
      overlay: () => document.querySelector<HTMLElement>(OVERLAY),
    }),
  },
];

describe.each(GUESTS)('the pinned Add Node overlay: $name guest', ({ mount }) => {
  let w: Mounted;
  beforeEach(() => {
    w = mount();
  });

  const pinned = () => w.overlay()?.getAttribute('data-pinned') === 'true';
  function pin() {
    fireEvent.click(within(w.scope).getByRole('button', { name: /^Add Node/ }));
    expect(pinned()).toBe(true);
  }

  it('Escape unpins it before the focused element hears it; unpinned, the element hears it', () => {
    const nodeKeys = vi.fn();
    w.render(
      <>
        <TooltipProvider>
          <LeftToolbar />
        </TooltipProvider>
        <div data-testid="node" tabIndex={0} onKeyDown={nodeKeys} />
      </>,
    );
    pin();
    const node = within(w.scope).getByTestId('node');
    node.focus();
    press(node, 'Escape');
    expect(w.overlay()).toBeNull();
    expect(nodeKeys).not.toHaveBeenCalled();

    press(node, 'Escape');
    expect(nodeKeys).toHaveBeenCalledTimes(1);
  });

  it('Escape during a type drag from it cancels the drag and leaves it pinned; the next Escape unpins it', async () => {
    await session.types.getState().initialize();
    w.render(
      <>
        <TooltipProvider>
          <LeftToolbar />
        </TooltipProvider>
        <div data-testid="node" tabIndex={0} />
      </>,
    );
    pin();
    const item = within(w.overlay()!).getAllByTestId('node-type-item')[0];
    fireEvent.pointerDown(item, { button: 0, clientX: 10, clientY: 10 });
    expect(isDragging()).toBe(true);
    const node = within(w.scope).getByTestId('node');
    node.focus();

    press(node, 'Escape');
    expect(isDragging()).toBe(false);
    expect(pinned()).toBe(true);

    press(node, 'Escape');
    expect(w.overlay()).toBeNull();
  });

  it('a click that began inside it keeps it pinned; a click elsewhere unpins it', () => {
    w.render(
      <TooltipProvider>
        <LeftToolbar />
      </TooltipProvider>,
    );
    pin();
    w.click(within(w.overlay()!).getByText('Node Types'));
    expect(pinned()).toBe(true);

    w.click(within(w.scope).getByTestId('left-toolbar'));
    expect(w.overlay()).toBeNull();
  });
});
