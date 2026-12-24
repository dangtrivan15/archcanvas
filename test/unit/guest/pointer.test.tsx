import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { Edge } from '@/types';

// EdgeDetailPanel reads its canvas and graph from stores; the same stand-ins as its own test file.
const mockGraphState = { updateEdge: vi.fn(), addEntity: vi.fn().mockReturnValue({ ok: true }), addNote: vi.fn() };
vi.mock('@/store/graphStore', () => ({
  useGraphStore: Object.assign(vi.fn(() => mockGraphState), { getState: () => mockGraphState }),
  createGraphStore: () => ({ getState: () => mockGraphState }),
}));
vi.mock('@/store/fileStore', () => {
  const state = () => ({
    project: null,
    source: null,
    getCanvas: () => ({ data: { nodes: [], edges: [], entities: [{ name: 'Order', description: 'A purchase order' }] } }),
  });
  return {
    useFileStore: Object.assign((sel: (s: ReturnType<typeof state>) => unknown) => sel(state()), { getState: state }),
    createFileStore: () => ({ getState: state }),
  };
});
vi.mock('@/storage/patchCanvases', () => ({ isPatchCanvas: () => false }));

import { ContextMenu } from '@/components/shared/ContextMenu';
import { EdgeDetailPanel } from '@/components/panels/EdgeDetailPanel';
import { elementAt } from '@/guest/dom';
import { createTestSession, renderInSession } from '../../helpers/session';
import { mountEmbedGuest, renderInGuest } from '../../helpers/guest';
import type { Session } from '@/session';

let session: Session;
beforeEach(() => {
  session = createTestSession();
});

/**
 * An event as a listener on `document` receives one that began inside a shadow root. A browser retargets `target` to the
 * shadow host and keeps the real path in `composedPath()`; happy-dom does neither (design section 8). So: dispatch at the
 * host, and give the event the path a browser would: the element, its ancestors up through the shadow root, the host,
 * then the page up to the window. Reads of `target` see the host, as they do in a browser.
 */
function fromInside(inner: Element, type: string, init: EventInit = {}): Event {
  const path: EventTarget[] = [];
  let node: Node | null = inner;
  let host: Element | null = null;
  while (node) {
    path.push(node);
    if (node instanceof ShadowRoot) {
      host ??= node.host;
      node = node.host;
    } else node = node.parentNode;
  }
  path.push(window);
  const event = new Event(type, { bubbles: true, cancelable: true, composed: true, ...init });
  Object.defineProperty(event, 'composedPath', { value: () => path });
  expect(host).not.toBeNull();
  host!.dispatchEvent(event);
  return event;
}

const edge: Edge = { from: { node: 'a' }, to: { node: 'b' }, protocol: 'HTTP', label: 'call', entities: [] };

function menu(onClose: () => void) {
  const noop = () => {};
  return (
    <ContextMenu
      menu={{ target: { kind: 'canvas' }, x: 0, y: 0 }}
      onClose={onClose}
      onCanvasFitView={noop}
      onNodeEditProperties={noop}
      onNodeAddNote={noop}
      onNodeDelete={noop}
      onRefNodeDiveIn={noop}
      onEdgeEdit={noop}
      onEdgeDelete={noop}
    />
  );
}

describe('the context menu closes on a press outside it', () => {
  it('in an embed: a press on its item, seen retargeted, keeps it open; one outside closes it', () => {
    const embed = mountEmbedGuest();
    const onClose = vi.fn();
    renderInGuest(menu(onClose), { session, guest: embed });
    const item = within(embed.box).getByTestId('context-menu').querySelector('button')!;
    const outside = document.createElement('div');
    embed.box.appendChild(outside);

    const inside = fromInside(item, 'pointerdown');
    expect(inside.target).toBe(embed.host);
    expect(onClose).not.toHaveBeenCalled();

    fromInside(outside, 'pointerdown');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('on the website: a press on its item keeps it open; one outside closes it', () => {
    const onClose = vi.fn();
    renderInSession(menu(onClose), session);
    fireEvent.pointerDown(screen.getByTestId('context-menu').querySelector('button')!);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the edge panel's entity box closes on a press outside it", () => {
  it('in an embed: a press in the box, seen retargeted, keeps it open; one outside closes it', () => {
    const embed = mountEmbedGuest();
    renderInGuest(<EdgeDetailPanel edge={edge} canvasId="__root__" />, { session, guest: embed });
    const ui = within(embed.box);
    fireEvent.click(ui.getByText(/add entity/i));
    const input = ui.getByPlaceholderText(/entity/i);

    act(() => void fromInside(input, 'mousedown'));
    expect(ui.queryByPlaceholderText(/entity/i)).not.toBeNull();

    act(() => void fromInside(embed.box, 'mousedown'));
    expect(ui.queryByPlaceholderText(/entity/i)).toBeNull();
  });

  it('on the website: a press in the box keeps it open; one outside closes it', () => {
    renderInSession(<EdgeDetailPanel edge={edge} canvasId="__root__" />, session);
    fireEvent.click(screen.getByText(/add entity/i));
    fireEvent.mouseDown(screen.getByPlaceholderText(/entity/i));
    expect(screen.queryByPlaceholderText(/entity/i)).not.toBeNull();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByPlaceholderText(/entity/i)).toBeNull();
  });
});

describe('elementAt asks the root the element lives in', () => {
  it('in an embed: the shadow root, not the document', () => {
    const embed = mountEmbedGuest();
    const inner = document.createElement('button');
    embed.box.appendChild(inner);
    // happy-dom has no ShadowRoot.elementFromPoint (design section 8). A browser's answers with an element of that tree;
    // the document's answers with the host, the outermost thing it can see at the point.
    const fromShadow = vi.fn(() => inner);
    Object.defineProperty(embed.root, 'elementFromPoint', { value: fromShadow, configurable: true });
    const fromDocument = vi.spyOn(document, 'elementFromPoint').mockReturnValue(embed.host);

    expect(elementAt(embed.box, 3, 4)).toBe(inner);
    expect(fromShadow).toHaveBeenCalledWith(3, 4);
    expect(fromDocument).not.toHaveBeenCalled();
    fromDocument.mockRestore();
  });

  it('on the website: the document', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const fromDocument = vi.spyOn(document, 'elementFromPoint').mockReturnValue(el);
    expect(elementAt(el, 3, 4)).toBe(el);
    expect(fromDocument).toHaveBeenCalledWith(3, 4);
    fromDocument.mockRestore();
    el.remove();
  });
});
