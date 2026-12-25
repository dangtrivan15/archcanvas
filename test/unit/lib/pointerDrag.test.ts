import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('@/lib/createNodeFromType', () => ({ createNodeFromType: vi.fn() }));

import { startDrag, cancelDrag, isDragging } from '@/lib/pointerDrag';
import { createNodeFromType } from '@/lib/createNodeFromType';
import { websiteGuest, type Guest } from '@/guest';
import type { Session } from '@/session';
import { createTestSession } from '../../helpers/session';
import { mountEmbedGuest } from '../../helpers/guest';

let session: Session;
beforeEach(() => {
  session = createTestSession();
  session.view.reactFlow = { screenToFlowPosition: ({ x, y }: { x: number; y: number }) => ({ x: x - 100, y: y - 50 }) } as never;
  vi.mocked(createNodeFromType).mockClear();
});
afterEach(() => {
  cancelDrag();
  vi.restoreAllMocks();
});

interface Mounted {
  guest: Guest;
  /** Where the ghost is drawn. */
  popups: HTMLElement;
  /** Where the drag's flag goes. */
  theme: HTMLElement;
  /** An element of the workbench: the canvas and the focused element go in it. */
  app: HTMLElement;
  /** Where a stylesheet of the workbench goes. */
  styles: Node;
  /** Makes `el` the topmost element at every point, as the root the workbench lives in answers. */
  pointAt(el: Element): void;
}

const GUESTS: { name: string; mount: () => Mounted }[] = [
  {
    name: 'embed',
    mount: () => {
      const embed = mountEmbedGuest();
      return {
        guest: embed.guest,
        popups: embed.popups,
        theme: embed.box,
        app: embed.app,
        styles: embed.root,
        pointAt: (el) => {
          // happy-dom has no ShadowRoot.elementFromPoint (design section 8). A browser's answers with an element of the
          // shadow tree; the document's answers with the host, the outermost thing it can see at the point.
          Object.defineProperty(embed.root, 'elementFromPoint', { value: () => el, configurable: true });
          vi.spyOn(document, 'elementFromPoint').mockReturnValue(embed.host);
        },
      };
    },
  },
  {
    name: 'website',
    mount: () => {
      const app = document.createElement('div');
      document.body.appendChild(app);
      onTestFinished(() => app.remove());
      return {
        guest: websiteGuest(),
        popups: document.body,
        theme: document.documentElement,
        app,
        styles: document.head,
        pointAt: (el) => {
          vi.spyOn(document, 'elementFromPoint').mockReturnValue(el);
        },
      };
    },
  },
];

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });

function press(el: Element, key: string): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true });
  el.dispatchEvent(e);
  return e;
}

/** Every drag ghost on the page: in the document, or in an open shadow root in it. */
function ghosts(): Element[] {
  const shadows = [...document.querySelectorAll('*')].flatMap((el) => (el.shadowRoot ? [el.shadowRoot] : []));
  return [document, ...shadows].flatMap((root) => [...root.querySelectorAll('.archcanvas-drag-ghost')]);
}

/** The rule in `index.css` that keeps text from being selected during a type drag. */
function dragRule(): string {
  const css = readFileSync(path.resolve(__dirname, '../../../src-web/index.css'), 'utf8');
  const at = css.indexOf('/* Prevent native text selection during pointer drag');
  expect(at).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at) + 1);
}

describe.each(GUESTS)('a type drag: $name guest', ({ name, mount }) => {
  let w: Mounted;
  let canvas: HTMLElement;
  let pane: HTMLElement;
  beforeEach(() => {
    w = mount();
    canvas = document.createElement('div');
    pane = document.createElement('div');
    canvas.appendChild(pane);
    w.app.appendChild(canvas);
    session.view.canvasElement = canvas;
  });

  const begin = () => startDrag(session, w.guest, 'compute/service', 'Service', pointer('pointerdown', 10, 10));
  const moveTo = (x: number, y: number) => document.dispatchEvent(pointer('pointermove', x, y));
  const dropAt = (x: number, y: number) => document.dispatchEvent(pointer('pointerup', x, y));

  it("draws the ghost in the guest's pop-up parent, and flags the theme element until the drop", () => {
    begin();
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0].parentNode).toBe(w.popups);
    expect(w.theme.hasAttribute('data-type-drag')).toBe(true);
    expect(document.documentElement.hasAttribute('data-type-drag')).toBe(name === 'website');

    dropAt(10, 10);
    expect(ghosts()).toHaveLength(0);
    expect(w.theme.hasAttribute('data-type-drag')).toBe(false);
  });

  it("draws the ghost at the pointer, from the guest's area: the box's origin in an embed, the window's on the website", () => {
    // The ghost is fixed in the pop-up parent, whose containing block is the box in an embed.
    const box = { x: 100, y: 40, left: 100, top: 40, width: 800, height: 600, right: 900, bottom: 640 };
    vi.spyOn(w.theme, 'getBoundingClientRect').mockReturnValue({ ...box, toJSON: () => box } as DOMRect);
    begin();
    moveTo(300, 200);
    const ghost = ghosts()[0] as HTMLElement;
    const at = name === 'embed' ? ['200px', '160px'] : ['300px', '200px'];
    expect([ghost.style.left, ghost.style.top]).toEqual(at);
  });

  it("keeps text from being selected while it runs, through the workbench's stylesheet", () => {
    const style = document.createElement('style');
    style.textContent = dragRule();
    w.styles.appendChild(style);
    onTestFinished(() => style.remove());
    // A new element for each read: happy-dom keeps an element's computed style across an attribute change on <html>.
    const userSelect = () => {
      const text = document.createElement('p');
      text.textContent = 'Service';
      w.app.appendChild(text);
      return getComputedStyle(text).getPropertyValue('user-select');
    };

    begin();
    expect(userSelect()).toBe('none');
    dropAt(10, 10);
    expect(userSelect()).toBe('');
  });

  it('Escape cancels it: the ghost and the flag go, and a later drop over the canvas adds nothing', () => {
    begin();
    moveTo(200, 200);
    const e = press(name === 'embed' ? w.theme : document.body, 'Escape');
    expect(e.defaultPrevented).toBe(true);
    expect(isDragging()).toBe(false);
    expect(ghosts()).toHaveLength(0);
    expect(w.theme.hasAttribute('data-type-drag')).toBe(false);

    w.pointAt(pane);
    dropAt(400, 300);
    expect(createNodeFromType).not.toHaveBeenCalled();
  });

  it("a menu drawn under the drag isn't offered the Escape that cancels it, and is offered the next one", () => {
    const menu = vi.fn(() => true);
    onTestFinished(w.guest.keys.pushEscape('menu', menu));
    begin();
    const at = name === 'embed' ? w.theme : document.body;
    press(at, 'Escape');
    expect(isDragging()).toBe(false);
    expect(menu).not.toHaveBeenCalled();

    press(at, 'Escape');
    expect(menu).toHaveBeenCalledTimes(1);
  });

  it('Escape cancels it before the focused element hears it; with no drag, the element hears it', () => {
    const heard = vi.fn();
    const node = document.createElement('div');
    node.tabIndex = 0;
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') heard();
    });
    w.app.appendChild(node);
    node.focus();
    begin();
    press(node, 'Escape');
    expect(isDragging()).toBe(false);
    expect(heard).not.toHaveBeenCalled();

    press(node, 'Escape');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('a drop over the canvas adds the type at the flow position; a drop outside it adds nothing', () => {
    begin();
    moveTo(150, 120);
    w.pointAt(pane);
    dropAt(400, 300);
    expect(createNodeFromType).toHaveBeenCalledTimes(1);
    expect(createNodeFromType).toHaveBeenCalledWith(session, '__root__', 'compute/service', { x: 300, y: 250 });

    const outside = document.createElement('div');
    w.app.appendChild(outside);
    begin();
    moveTo(150, 120);
    w.pointAt(outside);
    dropAt(400, 300);
    expect(createNodeFromType).toHaveBeenCalledTimes(1);
  });
});
